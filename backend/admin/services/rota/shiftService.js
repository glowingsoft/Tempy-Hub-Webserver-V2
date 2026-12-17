const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { notifyStaff, notifyOrgManagers, whenOf } = require("../staff/staffNotify");
const { NotificationTypes } = require("@models/Notifications");
const { Shift } = require("@models/Shift");
const { ShiftClaim } = require("@models/ShiftClaim");
const { AttendanceDay } = require("@models/AttendanceDay");
const { StaffProfile } = require("@models/StaffProfile");
const { Branch } = require("@models/Branch");
const { User } = require("@models/UserModel");
const {
  paginateWithFacet,
  facetCount,
  statusTabCountFacets,
  statusTabCountsFromFacet,
  emptyStatusTabCounts,
} = require("@utils/paginate");
const { generateMeta } = require("@utils/responseUtil");
const { AppError } = require("@services/_errors/AppError");
const { assertMayDecideForStaff } = require("@adminServices/staff/staffAccess");
const {
  ShiftStatus,
  ShiftVisibility,
  ShiftClaimStatus,
  StaffProfileStatus,
  MembershipRole,
  ModuleSlug,
} = require("@models/domainEnums");
const {
  actorStanding,
  assertMayManageStaff,
  assertMayConfigureOwnSite,
  assertMayApproveForStaff,
  assertBranchInOrganization,
  scopeBranchFilter,
  applyLineManagerStaffScope,
} = require("./shiftAccess");
const { withClaimHours } = require("./shiftClaimHours");

const DEFAULT_EARLY_CLOCK_IN_MINUTES = 60;
const DEFAULT_TZ = "Europe/London";
const DEFAULT_MAX_SHIFT_HOURS = 12;

const SHIFT_STATUSES = Object.values(ShiftStatus);

const emptyShiftStatusCounts = () => emptyStatusTabCounts(SHIFT_STATUSES);

/** Tab counts ignore `status` so each status total stays independent of the list filter. */
const shiftStatusCountFacets = (countMatch) =>
  statusTabCountFacets(countMatch, SHIFT_STATUSES);

const shiftStatusCountsFromFacet = (result) =>
  statusTabCountsFromFacet(result, SHIFT_STATUSES);

const parseShiftStatus = (status) => {
  if (status == null || String(status).trim() === "" || String(status).trim() === "all") {
    return undefined;
  }
  const value = String(status).trim();
  if (!SHIFT_STATUSES.includes(value)) throw new AppError("invalid_shift_status", 400);
  return value;
};

const MY_SHIFT_STATUSES = [
  ShiftStatus.SCHEDULED,
  ShiftStatus.CANCELLED,
  ShiftStatus.COMPLETED,
];

const emptyMyShiftStatusCounts = () => emptyStatusTabCounts(MY_SHIFT_STATUSES);

const myShiftStatusCountFacets = (countMatch) =>
  statusTabCountFacets(countMatch, MY_SHIFT_STATUSES);

const myShiftStatusCountsFromFacet = (result) =>
  statusTabCountsFromFacet(result, MY_SHIFT_STATUSES);

const MY_SHIFT_HOUR_STATUSES = [ShiftStatus.SCHEDULED, ShiftStatus.COMPLETED];

const roundShiftHours = (value) => Math.round(Number(value || 0) * 10) / 10;

const myShiftHoursFacet = (countMatch) => ({
  hours: [
    {
      $match: {
        ...countMatch,
        status: { $in: MY_SHIFT_HOUR_STATUSES },
      },
    },
    {
      $group: {
        _id: null,
        shiftCount: { $sum: 1 },
        shiftHours: {
          $sum: {
            $divide: [{ $subtract: ["$endsAt", "$startsAt"] }, 3600000],
          },
        },
      },
    },
  ],
});

const myShiftHoursFromFacet = (result, contractedWeeklyHours) => {
  const row = result?.hours?.[0];
  return {
    contractedWeeklyHours: Number(contractedWeeklyHours) || 0,
    shiftHours: roundShiftHours(row?.shiftHours),
    shiftCount: row?.shiftCount || 0,
  };
};

const parseMyShiftStatus = (status) => {
  if (status == null || String(status).trim() === "" || String(status).trim() === "all") {
    return undefined;
  }
  const value = String(status).trim();
  if (!MY_SHIFT_STATUSES.includes(value)) {
    throw new AppError("invalid_shift_status", 400);
  }
  return value;
};

const MY_SHIFT_LOOKUPS = [
  {
    $lookup: {
      from: Branch.collection.name,
      localField: "branchId",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, code: 1, status: 1 } }, { $limit: 1 }],
      as: "_branch",
    },
  },
  {
    $lookup: {
      from: StaffProfile.collection.name,
      localField: "staffId",
      foreignField: "_id",
      pipeline: [
        { $project: { userId: 1, employeeCode: 1 } },
        { $limit: 1 },
      ],
      as: "_staff",
    },
  },
  {
    $lookup: {
      from: User.collection.name,
      localField: "_staff.userId",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, email: 1 } }, { $limit: 1 }],
      as: "_user",
    },
  },
  {
    $addFields: {
      branch: {
        $cond: [
          { $ifNull: [{ $arrayElemAt: ["$_branch._id", 0] }, false] },
          {
            _id: { $arrayElemAt: ["$_branch._id", 0] },
            name: { $arrayElemAt: ["$_branch.name", 0] },
            code: { $arrayElemAt: ["$_branch.code", 0] },
            status: { $arrayElemAt: ["$_branch.status", 0] },
          },
          null,
        ],
      },
      staff: {
        $cond: [
          { $ifNull: [{ $arrayElemAt: ["$_staff._id", 0] }, false] },
          {
            _id: { $arrayElemAt: ["$_staff._id", 0] },
            employeeCode: { $arrayElemAt: ["$_staff.employeeCode", 0] },
            name: { $ifNull: [{ $arrayElemAt: ["$_user.name", 0] }, ""] },
            email: { $ifNull: [{ $arrayElemAt: ["$_user.email", 0] }, ""] },
          },
          null,
        ],
      },
    },
  },
  { $unset: ["_branch", "_staff", "_user"] },
];

const OPEN_CLAIM_STATUSES = [
  ShiftClaimStatus.PENDING,
  ShiftClaimStatus.APPROVED,
];

const OPEN_SHIFT_FILTERS = ["available", "claimed"];

const parseOpenShiftClaim = (claim) => {
  if (claim == null || String(claim).trim() === "" || String(claim).trim() === "all") {
    return undefined;
  }
  const value = String(claim).trim().toLowerCase();
  if (!OPEN_SHIFT_FILTERS.includes(value)) {
    throw new AppError("invalid_open_shift_claim", 400);
  }
  return value;
};

const claimedOpenShiftIds = (staffId) =>
  ShiftClaim.distinct("shiftId", {
    staffId,
    status: { $in: OPEN_CLAIM_STATUSES },
  });

const myClaimLookupStages = (staffId) => [
  {
    $lookup: {
      from: ShiftClaim.collection.name,
      let: { shiftId: "$_id" },
      pipeline: [
        {
          $match: {
            staffId,
            status: { $in: OPEN_CLAIM_STATUSES },
            $expr: { $eq: ["$shiftId", "$$shiftId"] },
          },
        },
        { $sort: { createdAt: -1 } },
        { $limit: 1 },
        { $project: { _id: 1, status: 1, note: 1, createdAt: 1 } },
      ],
      as: "_myClaim",
    },
  },
  {
    $addFields: {
      myClaim: { $ifNull: [{ $arrayElemAt: ["$_myClaim", 0] }, null] },
    },
  },
  { $unset: "_myClaim" },
];

const SHIFT_CLAIM_STATUSES = Object.values(ShiftClaimStatus);

const emptyShiftClaimStatusCounts = () =>
  emptyStatusTabCounts(SHIFT_CLAIM_STATUSES);

/** Tab counts ignore `status` so each claim-status total stays independent of the list filter. */
const shiftClaimStatusCountFacets = (countMatch) =>
  statusTabCountFacets(countMatch, SHIFT_CLAIM_STATUSES);

const shiftClaimStatusCountsFromFacet = (result) =>
  statusTabCountsFromFacet(result, SHIFT_CLAIM_STATUSES);

const parseShiftClaimStatus = (status) => {
  if (status == null || String(status).trim() === "" || String(status).trim() === "all") {
    return undefined;
  }
  const value = String(status).trim();
  if (!SHIFT_CLAIM_STATUSES.includes(value)) {
    throw new AppError("invalid_shift_claim_status", 400);
  }
  return value;
};

const maxShiftHoursOf = (settings) => {
  const hours = Number(settings?.maxShiftHours);
  return Number.isFinite(hours) && hours >= 1 ? hours : DEFAULT_MAX_SHIFT_HOURS;
};

const earlyClockInMinutesOf = (settings) => {
  const minutes = Number(settings?.earlyClockInMinutes);
  return Number.isFinite(minutes) && minutes >= 0
    ? minutes
    : DEFAULT_EARLY_CLOCK_IN_MINUTES;
};

const branchTimezone = async (branchId) => {
  const branch = await Branch.findById(branchId).select("timezone").lean();
  return branch?.timezone || DEFAULT_TZ;
};

const loadBranchRota = async (branchId) => {
  const branch = await Branch.findById(branchId)
    .select("timezone settings.maxShiftHours")
    .lean();
  return {
    timezone: branch?.timezone || DEFAULT_TZ,
    maxShiftHours: maxShiftHoursOf(branch?.settings),
  };
};

const assertShiftDuration = (times, maxShiftHours) => {
  const hours =
    (new Date(times.endsAt) - new Date(times.startsAt)) / 3600000;
  if (hours > maxShiftHours) {
    throw new AppError("shift_exceeds_max_hours", 400);
  }
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const toZoneMoment = (value, timezone) => {
  const tz = timezone || DEFAULT_TZ;
  if (value instanceof Date) return moment(value).tz(tz);
  const raw = String(value).trim();
  if (/Z$/i.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) {
    return moment.parseZone(raw).tz(tz);
  }
  return moment.tz(raw, tz);
};

const parseQueryInstant = (value, timezone, endOfDay) => {
  if (value == null || String(value).trim() === "") return undefined;
  const raw = String(value).trim();
  const tz = timezone || DEFAULT_TZ;
  const m = DATE_ONLY.test(raw)
    ? moment.tz(raw, "YYYY-MM-DD", true, tz)
    : toZoneMoment(raw, tz);
  if (!m.isValid()) throw new AppError("invalid_shift_times", 400);
  if (DATE_ONLY.test(raw)) {
    return (endOfDay ? m.endOf("day") : m.startOf("day")).toDate();
  }
  return m.toDate();
};

const startsAtQueryRange = (from, to, timezone) => {
  if (!from && !to) return undefined;
  const range = {};
  if (from) range.$gte = parseQueryInstant(from, timezone, false);
  if (to) range.$lte = parseQueryInstant(to, timezone, true);
  return range;
};

const parseShiftTimes = (
  startsAt,
  endsAt,
  timezone,
  { requireFutureStart = true } = {}
) => {
  const tz = timezone || DEFAULT_TZ;
  const start = toZoneMoment(startsAt, tz);
  const end = toZoneMoment(endsAt, tz);

  if (!start.isValid() || !end.isValid()) {
    throw new AppError("invalid_shift_times", 400);
  }
  if (!end.isAfter(start)) throw new AppError("shift_end_before_start", 400);
  if (requireFutureStart && start.isBefore(moment.tz(tz))) {
    throw new AppError("shift_starts_in_past", 400);
  }

  return { startsAt: start.toDate(), endsAt: end.toDate() };
};

const sameInstant = (a, b) => new Date(a).getTime() === new Date(b).getTime();

const findLinkedAttendance = (shiftId) =>
  AttendanceDay.findOne({ shiftId }).sort({ clockInAt: -1 }).lean();

const assertNoStaffOverlap = async (shift) => {
  if (!shift.staffId) return;

  const match = {
    organizationId: shift.organizationId,
    staffId: shift.staffId,
    status: ShiftStatus.SCHEDULED,
    startsAt: { $lt: shift.endsAt },
    endsAt: { $gt: shift.startsAt },
  };
  if (shift._id) match._id = { $ne: shift._id };

  const clash = await Shift.findOne(match).select("_id").lean();
  if (clash) throw new AppError("shift_overlaps_existing", 409);
};

const notifyShiftAssigned = ({ staffId, subjectId, shift, timezone }) => {
  if (!staffId || !shift) return Promise.resolve();
  return notifyStaff({
    staffId,
    subjectId,
    type: NotificationTypes.SHIFT_ASSIGNED,
    objectId: shift._id,
    objectType: "shift",
    title: "You have been booked on a shift",
    body: `You have been assigned the shift on ${whenOf(shift.startsAt, timezone)}.`,
  });
};

/** Line Manager books only direct reports; own shifts must go through a claim. */
const assertLineManagerMayBookStaff = async ({
  standing,
  actor,
  organizationId,
  branchId,
  staffId,
}) => {
  if (standing.role !== MembershipRole.LINE_MANAGER) return;
  if (!staffId) throw new AppError("insufficient_role", 403);

  const self = await StaffProfile.findOne({
    userId: actor._id,
    organizationId,
    status: StaffProfileStatus.ACTIVE,
  })
    .select("_id")
    .lean();
  if (self && String(self._id) === String(staffId)) {
    throw new AppError("line_manager_must_claim_own_shift", 403);
  }

  await assertMayApproveForStaff({
    standing,
    actor,
    organizationId,
    branchId,
    targetStaffId: staffId,
  });
};

const applyShiftTimes = async (shift, { startsAt, endsAt, attendance }) => {
  const { timezone, maxShiftHours } = await loadBranchRota(shift.branchId);
  const startLocked = attendance && startsAt !== undefined && !sameInstant(startsAt, shift.startsAt);
  const sessionOpen = attendance && !attendance.clockOutAt;
  const sessionClosed = attendance && attendance.clockOutAt;

  if (sessionClosed && (startsAt !== undefined || endsAt !== undefined)) {
    throw new AppError("shift_times_locked_after_clock_out", 400);
  }
  if (startLocked) throw new AppError("shift_start_locked_after_clock_in", 400);

  const times = parseShiftTimes(
    startsAt ?? shift.startsAt,
    endsAt ?? shift.endsAt,
    timezone,
    { requireFutureStart: !attendance && startsAt !== undefined }
  );

  if (sessionOpen && endsAt !== undefined) {
    const now = moment.tz(timezone);
    if (!moment(times.endsAt).isAfter(now)) {
      throw new AppError("shift_end_must_be_in_future", 400);
    }
    if (!moment(times.endsAt).isAfter(attendance.clockInAt)) {
      throw new AppError("shift_end_before_clock_in", 400);
    }
  }

  assertShiftDuration(times, maxShiftHours);
  shift.startsAt = times.startsAt;
  shift.endsAt = times.endsAt;
};

const assertShiftNotLockedByAttendance = (
  attendance,
  { open, staffId, status, currentStaffId }
) => {
  if (!attendance) return;
  const cancel = status === ShiftStatus.CANCELLED;
  const unassign = open === true || (staffId !== undefined && !staffId);
  const reassign =
    staffId && String(staffId) !== String(currentStaffId || "");
  if (unassign || cancel || reassign) {
    throw new AppError("shift_locked_after_attendance", 400);
  }
};

const requireStaffProfile = async (userId, organizationId) => {
  const profile = await StaffProfile.findOne({
    userId,
    organizationId,
    status: StaffProfileStatus.ACTIVE,
  }).lean();

  if (!profile) throw new AppError("staff_profile_not_found", 403);
  return profile;
};

const branchSummary = (branch) =>
  branch
    ? { _id: branch._id, name: branch.name, code: branch.code, status: branch.status }
    : null;

const staffSummary = (profile, userById) => {
  if (!profile) return null;
  const user = userById.get(String(profile.userId));
  return {
    _id: profile._id,
    employeeCode: profile.employeeCode,
    name: user?.name || "",
    email: user?.email || "",
  };
};

const attachShiftDetails = async (shifts) => {
  if (!shifts?.length) return shifts;

  const branchIds = [...new Set(shifts.map((s) => String(s.branchId)))];
  const staffIds = [
    ...new Set(
      shifts.filter((s) => s.staffId).map((s) => String(s.staffId))
    ),
  ];

  const [branches, staffProfiles] = await Promise.all([
    Branch.find({ _id: { $in: branchIds } })
      .select("_id name code status")
      .lean(),
    staffIds.length
      ? StaffProfile.find({ _id: { $in: staffIds } })
          .select("_id userId employeeCode")
          .lean()
      : [],
  ]);

  const userIds = staffProfiles.map((p) => p.userId);
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } })
        .select("name email")
        .lean()
    : [];

  const branchById = new Map(branches.map((b) => [String(b._id), b]));
  const staffById = new Map(staffProfiles.map((p) => [String(p._id), p]));
  const userById = new Map(users.map((u) => [String(u._id), u]));

  return shifts.map((shift) => ({
    ...shift,
    branch: branchSummary(branchById.get(String(shift.branchId))),
    staff: shift.staffId
      ? staffSummary(staffById.get(String(shift.staffId)), userById)
      : null,
  }));
};

const getShiftOrThrow = async (shiftId, organizationId) => {
  const shift = await Shift.findOne({ _id: shiftId, organizationId }).lean();
  if (!shift) throw new AppError("shift_not_found", 404);
  return shift;
};

const createShift = async ({
  actor,
  organizationId,
  branchId,
  startsAt,
  endsAt,
  staffId,
  visibility,
  urgentCover,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const scopedBranchId = scopeBranchFilter(standing, branchId);
  if (!scopedBranchId) throw new AppError("branch_scope_required", 400);

  assertMayConfigureOwnSite(standing, scopedBranchId);
  await assertBranchInOrganization(scopedBranchId, organizationId);
  await assertLineManagerMayBookStaff({
    standing,
    actor,
    organizationId,
    branchId: scopedBranchId,
    staffId,
  });

  const { timezone, maxShiftHours } = await loadBranchRota(scopedBranchId);
  const times = parseShiftTimes(startsAt, endsAt, timezone);
  assertShiftDuration(times, maxShiftHours);

  if (staffId) {
    const profile = await StaffProfile.findOne({
      _id: staffId,
      organizationId,
      status: StaffProfileStatus.ACTIVE,
    }).lean();
    if (!profile) throw new AppError("staff_profile_not_found", 404);
    if (String(profile.branchId) !== String(scopedBranchId)) {
      throw new AppError("staff_not_in_branch", 400);
    }
  }

  await assertNoStaffOverlap({
    organizationId,
    staffId: staffId || null,
    startsAt: times.startsAt,
    endsAt: times.endsAt,
  });

  const isOpen = !staffId;
  const shift = await Shift.create({
    organizationId,
    branchId: scopedBranchId,
    staffId: staffId || null,
    startsAt: times.startsAt,
    endsAt: times.endsAt,
    status: isOpen ? ShiftStatus.OPEN : ShiftStatus.SCHEDULED,
    visibility: visibility || ShiftVisibility.BRANCH,
    urgentCover: Boolean(urgentCover),
    openedAt: isOpen ? new Date() : null,
  });

  const [withDetails] = await attachShiftDetails([shift.toObject()]);
  if (staffId) {
    await notifyShiftAssigned({
      staffId,
      subjectId: actor._id,
      shift,
      timezone,
    });
  }
  return withDetails;
};

const listShifts = async ({
  organizationId,
  page,
  limit,
  skip,
  branchId,
  status,
  staffId,
  from,
  to,
  actor,
}) => {
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };

  if (actor) {
    const standing = await actorStanding(actor, organizationId);
    const scopedBranchId = scopeBranchFilter(standing, branchId);
    if (scopedBranchId) {
      match.branchId = new mongoose.Types.ObjectId(String(scopedBranchId));
    } else if (branchId) {
      match.branchId = new mongoose.Types.ObjectId(String(branchId));
    }

    const inScope = await applyLineManagerStaffScope({
      match,
      standing,
      actor,
      organizationId,
      staffId,
      staffIdField: "staffId",
    });
    if (!inScope) {
      return {
        data: [],
        meta: {
          ...generateMeta(page, limit, 0),
          counts: emptyShiftStatusCounts(),
        },
      };
    }
  } else if (branchId) {
    match.branchId = new mongoose.Types.ObjectId(String(branchId));
  }

  if (!actor && staffId) {
    match.staffId = new mongoose.Types.ObjectId(String(staffId));
  }

  const startsAtRange = startsAtQueryRange(
    from,
    to,
    branchId ? await branchTimezone(branchId) : DEFAULT_TZ
  );
  if (startsAtRange) match.startsAt = startsAtRange;

  const countMatch = { ...match };
  const shiftStatus = parseShiftStatus(status);
  if (shiftStatus) match.status = shiftStatus;

  const { data, meta, result } = await paginateWithFacet({
    model: Shift,
    match,
    page,
    limit,
    skip,
    sort: from || to ? { startsAt: 1 } : { createdAt: -1 },
    extraFacets: shiftStatusCountFacets(countMatch),
  });

  return {
    data: await attachShiftDetails(data),
    meta: { ...meta, counts: shiftStatusCountsFromFacet(result) },
  };
};

const getShift = async ({ shiftId, organizationId }) => {
  const shift = await getShiftOrThrow(shiftId, organizationId);
  const [withDetails] = await attachShiftDetails([shift]);
  return withDetails;
};

const isOpenVisibleToStaff = (shift, profile) =>
  shift.status === ShiftStatus.OPEN &&
  !shift.staffId &&
  (shift.visibility === ShiftVisibility.ORGANIZATION ||
    String(shift.branchId) === String(profile.branchId));

const assertShiftHasNotStarted = (shift) => {
  if (new Date(shift.startsAt) <= new Date()) {
    throw new AppError("shift_starts_in_past", 400);
  }
};

const getMyShift = async ({ userId, organizationId, shiftId }) => {
  const profile = await requireStaffProfile(userId, organizationId);
  const shift = await getShiftOrThrow(shiftId, organizationId);
  const assigned = String(shift.staffId || "") === String(profile._id);

  if (!assigned && !isOpenVisibleToStaff(shift, profile)) {
    throw new AppError("shift_not_visible", 403);
  }

  const [withDetails] = await attachShiftDetails([shift]);
  if (!isOpenVisibleToStaff(shift, profile)) return withDetails;

  const myClaim = await ShiftClaim.findOne({
    shiftId: shift._id,
    staffId: profile._id,
    status: { $in: OPEN_CLAIM_STATUSES },
  })
    .select("_id status note createdAt")
    .sort({ createdAt: -1 })
    .lean();

  return { ...withDetails, myClaim: myClaim || null };
};

const updateShift = async ({
  actor,
  shiftId,
  organizationId,
  startsAt,
  endsAt,
  staffId,
  status,
  visibility,
  urgentCover,
  open,
}) => {
  const shift = await Shift.findOne({ _id: shiftId, organizationId });
  if (!shift) throw new AppError("shift_not_found", 404);

  const previousStaffId = shift.staffId ? String(shift.staffId) : "";

  const standing = await actorStanding(actor, organizationId);
  assertMayConfigureOwnSite(standing, shift.branchId);

  const attendance = await findLinkedAttendance(shift._id);
  assertShiftNotLockedByAttendance(attendance, {
    open,
    staffId,
    status,
    currentStaffId: shift.staffId,
  });

  if (startsAt !== undefined || endsAt !== undefined) {
    await applyShiftTimes(shift, { startsAt, endsAt, attendance });
  }

  if (visibility !== undefined) shift.visibility = visibility;
  if (urgentCover !== undefined) shift.urgentCover = Boolean(urgentCover);

  if (open === true) {
    shift.staffId = null;
    shift.status = ShiftStatus.OPEN;
    shift.openedAt = new Date();
    shift.filledAt = null;
    shift.filledByClaimId = null;
  }

  if (staffId !== undefined) {
    if (!staffId) {
      shift.staffId = null;
      shift.status = ShiftStatus.OPEN;
      shift.openedAt = shift.openedAt || new Date();
    } else {
      const profile = await StaffProfile.findOne({
        _id: staffId,
        organizationId,
        status: StaffProfileStatus.ACTIVE,
      }).lean();
      if (!profile) throw new AppError("staff_profile_not_found", 404);
      if (String(profile.branchId) !== String(shift.branchId)) {
        throw new AppError("staff_not_in_branch", 400);
      }
      await assertLineManagerMayBookStaff({
        standing,
        actor,
        organizationId,
        branchId: shift.branchId,
        staffId,
      });
      shift.staffId = staffId;
      shift.status = ShiftStatus.SCHEDULED;
      shift.filledAt = new Date();
    }
  }

  if (status !== undefined) {
    if (!Object.values(ShiftStatus).includes(status)) {
      throw new AppError("invalid_shift_status", 400);
    }
    shift.status = status;
    if (status === ShiftStatus.CANCELLED) {
      shift.staffId = null;
    }
  }

  if (!shift.isModified()) throw new AppError("nothing_to_update", 400);

  await assertNoStaffOverlap(shift);
  await shift.save();
  const assignedId = shift.staffId ? String(shift.staffId) : "";
  if (assignedId && assignedId !== previousStaffId) {
    await notifyShiftAssigned({
      staffId: shift.staffId,
      subjectId: actor._id,
      shift,
      timezone: await branchTimezone(shift.branchId),
    });
  }
  const [withDetails] = await attachShiftDetails([shift.toObject()]);
  return withDetails;
};

/** Assigned shifts overlapping [from, to] — no profile lookup or branch joins. */
const listStaffShiftsInRange = async ({
  staffId,
  organizationId,
  from,
  to,
  limit = 200,
}) => {
  if (!staffId || !from || !to) return [];
  return Shift.find({
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
    staffId,
    status: { $in: [ShiftStatus.SCHEDULED, ShiftStatus.COMPLETED] },
    startsAt: { $lt: new Date(to) },
    endsAt: { $gt: new Date(from) },
  })
    .sort({ startsAt: 1 })
    .limit(limit)
    .select("_id startsAt endsAt status branchId")
    .lean();
};

const listMyShifts = async ({
  userId,
  organizationId,
  from,
  to,
  status,
  page,
  limit,
  skip,
}) => {
  const profile = await requireStaffProfile(userId, organizationId);
  const tz = await branchTimezone(profile.branchId);
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
    staffId: profile._id,
    status: { $in: MY_SHIFT_STATUSES },
  };

  const startsAtRange = startsAtQueryRange(from, to, tz);
  if (startsAtRange) match.startsAt = startsAtRange;

  const countMatch = { ...match };
  const shiftStatus = parseMyShiftStatus(status);
  if (shiftStatus) match.status = shiftStatus;

  const ranged = Boolean(startsAtRange);
  const { data, meta, result } = await paginateWithFacet({
    model: Shift,
    match,
    page,
    limit,
    skip,
    sort: { startsAt: 1 },
    extraDataStages: MY_SHIFT_LOOKUPS,
    extraFacets: {
      ...myShiftStatusCountFacets(countMatch),
      ...(ranged ? myShiftHoursFacet(countMatch) : {}),
    },
  });

  return {
    data,
    meta: {
      ...meta,
      counts: myShiftStatusCountsFromFacet(result),
      ...(ranged
        ? myShiftHoursFromFacet(result, profile.contractedWeeklyHours)
        : {}),
    },
  };
};

const openShiftMatch = (profile, organizationId) => ({
  organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  status: ShiftStatus.OPEN,
  staffId: null,
  $or: [
    { branchId: profile.branchId, visibility: ShiftVisibility.BRANCH },
    { visibility: ShiftVisibility.ORGANIZATION },
  ],
});

const listOpenShifts = async ({
  userId,
  organizationId,
  from,
  to,
  claim,
  page,
  limit,
  skip,
}) => {
  const profile = await requireStaffProfile(userId, organizationId);
  const match = openShiftMatch(profile, organizationId);
  const claimTab = parseOpenShiftClaim(claim);
  const [tz, claimedIds] = await Promise.all([
    branchTimezone(profile.branchId),
    claimTab ? claimedOpenShiftIds(profile._id) : [],
  ]);
  const startsAtRange = startsAtQueryRange(from, to, tz);
  if (claimTab !== "claimed") {
    const now = new Date();
    match.startsAt = {
      $gte:
        startsAtRange?.$gte && startsAtRange.$gte > now
          ? startsAtRange.$gte
          : now,
    };
    if (startsAtRange?.$lte) match.startsAt.$lte = startsAtRange.$lte;
  } else if (startsAtRange) {
    match.startsAt = startsAtRange;
  }

  if (claimTab === "claimed") {
    if (!claimedIds.length) {
      return {
        data: [],
        meta: generateMeta(page || 1, limit || 10, 0),
      };
    }
    match._id = { $in: claimedIds };
  } else if (claimTab === "available" && claimedIds.length) {
    match._id = { $nin: claimedIds };
  }

  const applyLimit = Number.isFinite(page) && Number.isFinite(limit);
  return paginateWithFacet({
    model: Shift,
    match,
    page: applyLimit ? page : 1,
    limit: applyLimit ? limit : 0,
    skip: applyLimit ? skip : 0,
    applyLimit,
    sort: { startsAt: 1 },
    extraDataStages: [
      ...MY_SHIFT_LOOKUPS,
      ...myClaimLookupStages(profile._id),
    ],
  });
};

const getActiveShiftForStaff = async ({ staffProfile, organizationId }) => {
  const branch = await Branch.findById(staffProfile.branchId)
    .select("settings.lateGraceMinutes settings.earlyClockInMinutes timezone")
    .lean();

  const tz = branch?.timezone || DEFAULT_TZ;
  const now = moment.tz(tz);
  const earliestClockIn = now
    .clone()
    .add(earlyClockInMinutesOf(branch?.settings), "minutes");

  const shift = await Shift.findOne({
    organizationId,
    staffId: staffProfile._id,
    status: ShiftStatus.SCHEDULED,
    startsAt: { $lte: earliestClockIn.toDate() },
    endsAt: { $gte: now.toDate() },
  })
    .sort({ startsAt: -1 })
    .lean();

  if (!shift) return { shift: null, clockInEligible: false };

  const [withDetails] = await attachShiftDetails([shift]);

  return {
    shift: withDetails,
    clockInEligible: true,
    graceMinutes: branch?.settings?.lateGraceMinutes ?? 5,
  };
};

const getActiveShift = async ({ userId, organizationId }) => {
  const profile = await requireStaffProfile(userId, organizationId);
  return getActiveShiftForStaff({ staffProfile: profile, organizationId });
};

const createClaim = async ({ userId, organizationId, shiftId, note }) => {
  const profile = await requireStaffProfile(userId, organizationId);
  const shift = await getShiftOrThrow(shiftId, organizationId);

  if (!isOpenVisibleToStaff(shift, profile)) {
    if (shift.status !== ShiftStatus.OPEN || shift.staffId) {
      throw new AppError("shift_not_open", 400);
    }
    throw new AppError("shift_not_visible", 403);
  }

  assertShiftHasNotStarted(shift);

  const existing = await ShiftClaim.findOne({
    shiftId,
    staffId: profile._id,
    status: { $in: [ShiftClaimStatus.PENDING, ShiftClaimStatus.APPROVED] },
  }).lean();

  if (existing) throw new AppError("shift_claim_already_exists", 409);

  const claim = await ShiftClaim.create({
    shiftId,
    organizationId,
    branchId: profile.branchId,
    staffId: profile._id,
    note: note || "",
  });

  await notifyOrgManagers({
    organizationId,
    branchId: profile.branchId,
    includeOwner: false,
    preference: "shiftClaims",
    subjectId: userId,
    type: NotificationTypes.SHIFT_CLAIM_PENDING,
    objectId: claim._id,
    objectType: "shiftClaim",
    title: "Shift claim waiting",
    body: `${profile.employeeCode || "Staff"} claimed the shift on ${whenOf(shift.startsAt, await branchTimezone(shift.branchId))}.`,
  });

  return claim.toObject();
};

const withdrawClaim = async ({ userId, organizationId, claimId }) => {
  const profile = await requireStaffProfile(userId, organizationId);
  const claim = await ShiftClaim.findOne({
    _id: claimId,
    organizationId,
    staffId: profile._id,
    status: ShiftClaimStatus.PENDING,
  });

  if (!claim) throw new AppError("shift_claim_not_found", 404);

  claim.status = ShiftClaimStatus.WITHDRAWN;
  await claim.save();
  return claim.toObject();
};

const claimUserProject = [{ $project: { name: 1, email: 1 } }];

/** Lookups run after paging, and only for ids that are set. */
const claimDetailStages = [
  {
    $lookup: {
      from: Shift.collection.name,
      localField: "shiftId",
      foreignField: "_id",
      pipeline: [{ $project: { startsAt: 1, endsAt: 1, status: 1, branchId: 1 } }],
      as: "shift",
    },
  },
  {
    $lookup: {
      from: Branch.collection.name,
      localField: "branchId",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, code: 1, status: 1 } }],
      as: "branch",
    },
  },
  {
    $lookup: {
      from: StaffProfile.collection.name,
      localField: "staffId",
      foreignField: "_id",
      pipeline: [
        {
          $lookup: {
            from: User.collection.name,
            localField: "userId",
            foreignField: "_id",
            pipeline: claimUserProject,
            as: "user",
          },
        },
        {
          $project: {
            employeeCode: 1,
            name: { $ifNull: [{ $arrayElemAt: ["$user.name", 0] }, ""] },
            email: { $ifNull: [{ $arrayElemAt: ["$user.email", 0] }, ""] },
          },
        },
      ],
      as: "staff",
    },
  },
  {
    $lookup: {
      from: User.collection.name,
      localField: "decidedBy",
      foreignField: "_id",
      pipeline: claimUserProject,
      as: "decidedByUser",
    },
  },
  {
    $addFields: {
      shift: { $ifNull: [{ $arrayElemAt: ["$shift", 0] }, null] },
      branch: { $ifNull: [{ $arrayElemAt: ["$branch", 0] }, null] },
      staff: { $ifNull: [{ $arrayElemAt: ["$staff", 0] }, null] },
      decidedByUser: { $ifNull: [{ $arrayElemAt: ["$decidedByUser", 0] }, null] },
    },
  },
];

const emptyClaimsPage = (page, limit) => ({
  data: [],
  meta: {
    ...generateMeta(page, limit, 0),
    counts: emptyShiftClaimStatusCounts(),
  },
});

const staffIdsMatchingNameOrEmail = async (staffMatch, keyword) => {
  const term = String(keyword || "").trim();
  if (!term) return null;

  const regex = {
    $regex: term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    $options: "i",
  };
  const rows = await StaffProfile.aggregate([
    { $match: staffMatch },
    {
      $lookup: {
        from: User.collection.name,
        localField: "userId",
        foreignField: "_id",
        pipeline: [
          { $match: { $or: [{ name: regex }, { email: regex }] } },
          { $project: { _id: 1 } },
        ],
        as: "user",
      },
    },
    { $match: { user: { $ne: [] } } },
    { $project: { _id: 1 } },
  ]);
  return rows.map((row) => row._id);
};

const toClaimObjectId = (value, errorKey) => {
  if (value == null || String(value).trim() === "") return null;
  if (!mongoose.Types.ObjectId.isValid(String(value))) {
    throw new AppError(errorKey, 400);
  }
  return new mongoose.Types.ObjectId(String(value));
};

const listClaims = async ({
  organizationId,
  page,
  limit,
  skip,
  status,
  shiftId,
  branchId,
  keyword,
  actor,
}) => {
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };

  const shiftOid = toClaimObjectId(shiftId, "invalid_shift_id");
  if (shiftOid) match.shiftId = shiftOid;

  if (actor) {
    const standing = await actorStanding(actor, organizationId);
    const scopedBranchId = scopeBranchFilter(standing, branchId);
    const branchOid = toClaimObjectId(
      scopedBranchId || branchId,
      "invalid_branch_id",
    );
    if (branchOid) match.branchId = branchOid;

    const inScope = await applyLineManagerStaffScope({
      match,
      standing,
      actor,
      organizationId,
    });
    if (!inScope) return emptyClaimsPage(page, limit);
  } else {
    const branchOid = toClaimObjectId(branchId, "invalid_branch_id");
    if (branchOid) match.branchId = branchOid;
  }

  const namedStaffIds = await staffIdsMatchingNameOrEmail(
    {
      organizationId: match.organizationId,
      ...(match.branchId ? { branchId: match.branchId } : {}),
      ...(match.staffId ? { _id: match.staffId } : {}),
    },
    keyword,
  );
  if (namedStaffIds) {
    if (!namedStaffIds.length) return emptyClaimsPage(page, limit);
    match.staffId = { $in: namedStaffIds };
  }

  const countMatch = { ...match };
  const claimStatus = parseShiftClaimStatus(status);
  if (claimStatus) match.status = claimStatus;

  const { data, meta, result } = await paginateWithFacet({
    model: ShiftClaim,
    match,
    page,
    limit,
    skip,
    sort: { createdAt: -1 },
    extraDataStages: claimDetailStages,
    extraFacets: shiftClaimStatusCountFacets(countMatch),
  });

  return {
    data: await withClaimHours(data),
    meta: { ...meta, counts: shiftClaimStatusCountsFromFacet(result) },
  };
};

const getClaim = async ({ actor, organizationId, claimId }) => {
  if (!mongoose.Types.ObjectId.isValid(String(claimId))) {
    throw new AppError("invalid_id", 400);
  }

  const match = {
    _id: new mongoose.Types.ObjectId(String(claimId)),
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };
  const standing = await actorStanding(actor, organizationId);
  if (standing.branchId) match.branchId = standing.branchId;
  const inScope = await applyLineManagerStaffScope({
    match,
    standing,
    actor,
    organizationId,
  });
  if (!inScope) throw new AppError("shift_claim_not_found", 404);

  const [claim] = await ShiftClaim.aggregate([
    { $match: match },
    ...claimDetailStages,
  ]);
  if (!claim) throw new AppError("shift_claim_not_found", 404);
  const [withHours] = await withClaimHours([claim]);
  return withHours;
};

const approveClaim = async ({
  actor,
  organizationId,
  claimId,
  decisionNote,
  managerStaffId = null,
}) => {
  const claim = await ShiftClaim.findOne({
    _id: claimId,
    organizationId,
    status: ShiftClaimStatus.PENDING,
  });

  if (!claim) throw new AppError("shift_claim_not_found", 404);

  const shift = await Shift.findOne({
    _id: claim.shiftId,
    organizationId,
    status: ShiftStatus.OPEN,
  });

  if (!shift) throw new AppError("shift_not_open", 400);

  assertShiftHasNotStarted(shift);
  await assertNoStaffOverlap({
    _id: shift._id,
    organizationId,
    staffId: claim.staffId,
    startsAt: shift.startsAt,
    endsAt: shift.endsAt,
  });

  const standing = await actorStanding(actor, organizationId);
  await assertMayApproveForStaff({
    standing,
    actor,
    organizationId,
    branchId: shift.branchId,
    targetStaffId: claim.staffId,
    managerStaffId,
  });
  await assertMayDecideForStaff({
    standing,
    organizationId,
    targetStaffId: claim.staffId,
  });

  const session = await mongoose.startSession();
  session.startTransaction();
  let otherPending = [];

  try {
    claim.status = ShiftClaimStatus.APPROVED;
    claim.decidedBy = actor._id;
    claim.decidedAt = new Date();
    claim.decisionNote = decisionNote || "";
    await claim.save({ session });

    shift.staffId = claim.staffId;
    shift.status = ShiftStatus.SCHEDULED;
    shift.filledAt = new Date();
    shift.filledByClaimId = claim._id;
    await shift.save({ session });

    otherPending = await ShiftClaim.find({
      shiftId: shift._id,
      _id: { $ne: claim._id },
      status: ShiftClaimStatus.PENDING,
    })
      .select("_id staffId")
      .lean()
      .session(session);

    if (otherPending.length) {
      await ShiftClaim.updateMany(
        {
          _id: { $in: otherPending.map((row) => row._id) },
        },
        {
          $set: {
            status: ShiftClaimStatus.REJECTED,
            decidedBy: actor._id,
            decidedAt: new Date(),
            decisionNote: "Another claim was approved",
          },
        },
        { session }
      );
    }

    await session.commitTransaction();
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }

  const timezone = await branchTimezone(shift.branchId);
  const when = whenOf(shift.startsAt, timezone);
  await Promise.all([
    notifyStaff({
      staffId: claim.staffId,
      subjectId: actor._id,
      type: NotificationTypes.SHIFT_CLAIM_UPDATE,
      objectId: claim._id,
      objectType: "shiftClaim",
      title: "Shift claim approved",
      body: `Your claim for the shift on ${when} was approved.`,
    }),
    ...otherPending.map((row) =>
      notifyStaff({
        staffId: row.staffId,
        subjectId: actor._id,
        type: NotificationTypes.SHIFT_CLAIM_UPDATE,
        objectId: row._id,
        objectType: "shiftClaim",
        title: "Shift claim rejected",
        body: `Your claim for the shift on ${when} was not approved.`,
      })
    ),
  ]);

  const [shiftDetails] = await attachShiftDetails([shift.toObject()]);
  return { claim: claim.toObject(), shift: shiftDetails };
};

const rejectClaim = async ({
  actor,
  organizationId,
  claimId,
  decisionNote,
  managerStaffId = null,
}) => {
  const claim = await ShiftClaim.findOne({
    _id: claimId,
    organizationId,
    status: ShiftClaimStatus.PENDING,
  });

  if (!claim) throw new AppError("shift_claim_not_found", 404);

  const shift = await Shift.findById(claim.shiftId).select("branchId startsAt").lean();
  const standing = await actorStanding(actor, organizationId);
  await assertMayApproveForStaff({
    standing,
    actor,
    organizationId,
    branchId: shift?.branchId || claim.branchId,
    targetStaffId: claim.staffId,
    managerStaffId,
  });
  await assertMayDecideForStaff({
    standing,
    organizationId,
    targetStaffId: claim.staffId,
  });

  claim.status = ShiftClaimStatus.REJECTED;
  claim.decidedBy = actor._id;
  claim.decidedAt = new Date();
  claim.decisionNote = decisionNote || "";
  await claim.save();

  await notifyStaff({
    staffId: claim.staffId,
    subjectId: actor._id,
    type: NotificationTypes.SHIFT_CLAIM_UPDATE,
    objectId: claim._id,
    objectType: "shiftClaim",
    title: "Shift claim rejected",
    body: shift?.startsAt
      ? `Your claim for the shift on ${whenOf(shift.startsAt, await branchTimezone(shift.branchId))} was not approved.`
      : "Your shift claim was not approved.",
  });

  return claim.toObject();
};

const createScheduledShiftFromAttendance = async ({
  organizationId,
  branchId,
  staffId,
  startsAt,
  endsAt,
}) => {
  await assertBranchInOrganization(branchId, organizationId);
  const { timezone, maxShiftHours } = await loadBranchRota(branchId);
  const times = parseShiftTimes(startsAt, endsAt, timezone, {
    requireFutureStart: false,
  });
  assertShiftDuration(times, maxShiftHours);

  const shift = await Shift.create({
    organizationId,
    branchId,
    staffId,
    startsAt: times.startsAt,
    endsAt: times.endsAt,
    status: ShiftStatus.SCHEDULED,
    filledAt: new Date(),
  });

  const [withDetails] = await attachShiftDetails([shift.toObject()]);
  return withDetails;
};

module.exports = {
  createShift,
  listShifts,
  getShift,
  getMyShift,
  updateShift,
  listMyShifts,
  listStaffShiftsInRange,
  listOpenShifts,
  getActiveShift,
  getActiveShiftForStaff,
  createClaim,
  withdrawClaim,
  listClaims,
  getClaim,
  approveClaim,
  rejectClaim,
  createScheduledShiftFromAttendance,
  ModuleSlug,
};
