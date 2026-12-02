/**
 * Line-manager staff profile screen: one staff id, one payload.
 * Scores reuse the same date math as dashboards and Team Compliance.
 */
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { Organization } = require("@models/Organization");
const { StaffProfile } = require("@models/StaffProfile");
const { User } = require("@models/UserModel");
const { JobTitle } = require("@models/JobTitle");
const { Branch } = require("@models/Branch");
const { AttendanceDay } = require("@models/AttendanceDay");
const { LeaveEntitlement } = require("@models/LeaveEntitlement");
const { LeaveRequest } = require("@models/LeaveRequest");
const { SupervisionRecord } = require("@models/SupervisionRecord");
const { AppraisalRecord } = require("@models/AppraisalRecord");
const { Requirement } = require("@models/Requirement");
const { RequirementAssignment } = require("@models/RequirementAssignment");
const { RequirementRecord } = require("@models/RequirementRecord");
const { RequirementEvidenceRequest } = require("@models/RequirementEvidenceRequest");
const { Document } = require("@models/Document");
const { DocumentSignature } = require("@models/DocumentSignature");
const { AppError } = require("@services/_errors/AppError");
const {
  actorStanding,
  lineTeamMatch,
} = require("@adminServices/staff/staffAccess");
const {
  DEFAULT_TZ,
  supervisionStanding,
} = require("@adminServices/supervision/supervisionSchedule");
const { effectiveIntervals } = require("@adminServices/appraisal/cycle");
const { cellFromDates } = require("@adminServices/requirements/requirementDates");
const { shapeFiles } = require("@adminServices/requirements/evidenceRequestService");
const { signerMatch } = require("@adminServices/documents/documentSigners");
const {
  entitlementYearFromDate,
  calculateHolidayEntitlement,
} = require("@adminServices/leave/leaveService");
const {
  MembershipRole,
  StaffProfileStatus,
  ModuleSlug,
  PresenceStatus,
  RequirementCellStatus,
  RequirementType,
  EvidenceRequestStatus,
  ComplianceMeetingStatus,
  AppraisalKind,
  LeaveType,
  LeaveRequestStatus,
  LeaveRequestSource,
  DocumentAudience,
} = require("@models/domainEnums");

const DAY_FORMAT = "YYYY-MM-DD";
const FULL_TIME_WEEKLY_HOURS = 37.5;
const URGENCY = [
  RequirementCellStatus.EXPIRED,
  RequirementCellStatus.DUE_SOON,
  RequirementCellStatus.IN_PROGRESS,
  RequirementCellStatus.VALID,
];
const CELL_STATUS = {
  [RequirementCellStatus.EXPIRED]: "expired",
  [RequirementCellStatus.DUE_SOON]: "dueSoon",
  [RequirementCellStatus.IN_PROGRESS]: "pending",
  [RequirementCellStatus.VALID]: "valid",
};

const toOid = (value, key) => {
  if (!mongoose.Types.ObjectId.isValid(value)) throw new AppError(key, 400);
  return new mongoose.Types.ObjectId(String(value));
};

const hours = (minutes) => Math.round((minutes / 60) * 10) / 10;

const remainingDaysOf = (row) => {
  if (!row) return 0;
  return (
    Number(row.entitlementDays || 0) +
    Number(row.carriedOverDays || 0) -
    Number(row.takenDays || 0) -
    Number(row.pendingDays || 0)
  );
};

const moduleOn = (organization, slug) => {
  const entry = (organization.moduleAccess || []).find(
    (row) => row.moduleSlug === slug,
  );
  return Boolean(
    entry?.enabled && (!entry.expiresAt || new Date(entry.expiresAt) > new Date()),
  );
};

const initialsOf = (name) =>
  String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

const meetingScore = (standing) => ({
  percent: standing.score,
  badge: standing.badge,
  completed: standing.completed,
  expected: standing.required,
  nextDueAt: standing.nextDueAt,
  completedThisCycle: standing.completedThisCycle,
  expectedThisCycle: standing.expectedThisCycle,
  intervalMonths: standing.intervalMonths,
});

const scoreAssignments = (rows, type, amberDays) => {
  const cells = rows
    .filter((row) => row.requirement?.type === type)
    .map((row) =>
      cellFromDates({
        assignment: row,
        latest: row.latest?.[0] || null,
        requirement: row.requirement,
        orgAmberDays: amberDays,
      }),
    );
  const expected = cells.filter((cell) => cell.expected).length;
  const done = cells.filter((cell) => cell.met).length;
  return {
    percent:
      expected === 0 ? null : Math.min(100, Math.round((done / expected) * 100)),
    done,
    expected,
  };
};

const loadStaff = async (staffId, organizationId) => {
  const [profile] = await StaffProfile.aggregate([
    {
      $match: {
        _id: staffId,
        organizationId,
        status: StaffProfileStatus.ACTIVE,
      },
    },
    {
      $lookup: {
        from: User.collection.name,
        localField: "userId",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1, email: 1, profileIcon: 1 } }],
        as: "user",
      },
    },
    { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: JobTitle.collection.name,
        localField: "jobTitleId",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1 } }],
        as: "jobTitle",
      },
    },
    { $unwind: { path: "$jobTitle", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: Branch.collection.name,
        localField: "branchId",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1, timezone: 1 } }],
        as: "branch",
      },
    },
    { $unwind: { path: "$branch", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        userId: 1,
        branchId: 1,
        jobTitleId: 1,
        startDate: 1,
        contractedWeeklyHours: 1,
        photoUrl: 1,
        phone: 1,
        employeeCode: 1,
        emergencyContactName: 1,
        emergencyContactPhone: 1,
        ward: 1,
        locationLabel: 1,
        reportsToStaffId: 1,
        supervisorStaffId: 1,
        supervisionIntervalMonths: 1,
        appraisalIntervalMonths: 1,
        name: { $ifNull: ["$user.name", ""] },
        email: { $ifNull: ["$user.email", ""] },
        profileIcon: { $ifNull: ["$user.profileIcon", ""] },
        jobTitle: { $ifNull: ["$jobTitle.name", ""] },
        siteName: { $ifNull: ["$branch.name", ""] },
        timezone: { $ifNull: ["$branch.timezone", DEFAULT_TZ] },
      },
    },
  ]);
  if (!profile) throw new AppError("staff_profile_not_found", 404);
  return profile;
};

const assertCanView = async ({ actor, organizationId, staff }) => {
  const standing = await actorStanding(actor, organizationId);
  if (standing.role === MembershipRole.STAFF) {
    throw new AppError("insufficient_role", 403);
  }

  if (
    standing.role === MembershipRole.SITE_MANAGER &&
    String(standing.branchId) !== String(staff.branchId)
  ) {
    throw new AppError("outside_managed_branch", 403);
  }

  if (standing.role !== MembershipRole.LINE_MANAGER) return;

  const manager = await StaffProfile.findOne({
    userId: actor._id,
    organizationId,
  })
    .select("_id")
    .lean();
  if (!manager) throw new AppError("staff_profile_not_found", 403);

  const allowed = await StaffProfile.exists({
    _id: staff._id,
    organizationId,
    ...lineTeamMatch(manager._id),
  });
  if (!allowed) throw new AppError("not_direct_report", 403);
};

const weekHours = async ({ staffId, timezone, now }) => {
  const start = moment.tz(now, timezone).startOf("isoWeek");
  const days = Array.from({ length: 7 }, (_, index) =>
    start.clone().add(index, "days").format(DAY_FORMAT),
  );
  const today = moment.tz(now, timezone).format(DAY_FORMAT);
  const rows = await AttendanceDay.aggregate([
    {
      $match: {
        staffId,
        workDate: {
          $gte: new Date(`${days[0]}T00:00:00Z`),
          $lte: new Date(`${days[6]}T00:00:00Z`),
        },
      },
    },
    {
      $project: {
        workDate: 1,
        workedMinutes: 1,
        clockInAt: 1,
        clockOutAt: 1,
        presenceStatus: 1,
      },
    },
  ]);
  let minutes = 0;
  rows.forEach((row) => {
    const date = row.workDate.toISOString().slice(0, 10);
    const open =
      !row.clockOutAt && row.presenceStatus !== PresenceStatus.CHECKED_OUT;
    minutes +=
      open && date === today
        ? Math.max(0, Math.round((now - new Date(row.clockInAt)) / 60000))
        : row.workedMinutes || 0;
  });
  return hours(minutes);
};

const holidayOf = async ({ staff, organization }) => {
  const year = entitlementYearFromDate();
  const entitlement = await LeaveEntitlement.findOne({
    staffId: staff._id,
    year,
    leaveType: LeaveType.ANNUAL,
  }).lean();
  const calculated = calculateHolidayEntitlement({
    startDate: staff.startDate,
    contractedWeeklyHours: staff.contractedWeeklyHours,
    year,
    ...(organization.settings?.defaultAnnualLeaveDays != null
      ? { fullYearDays: organization.settings.defaultAnnualLeaveDays }
      : {}),
  });
  const remaining = remainingDaysOf(entitlement);
  return {
    remainingDays: Math.round(remaining * 10) / 10,
    year,
    proRated:
      Number(calculated.entitlementDays) < Number(calculated.fullYearDays),
  };
};

const leaveScoresOf = async (staffId, now) => {
  const to = moment.tz(now, DEFAULT_TZ).endOf("day").toDate();
  const from = moment.tz(now, DEFAULT_TZ).subtract(12, "months").startOf("day").toDate();
  const [row] = await LeaveRequest.aggregate([
    {
      $match: {
        staffId,
        source: LeaveRequestSource.MANAGER_RECORDED,
        status: LeaveRequestStatus.CLOSED,
        leaveType: { $in: [LeaveType.SICK, LeaveType.ABSENCE] },
        startDate: { $lte: to },
        endDate: { $gte: from },
      },
    },
    {
      $group: {
        _id: "$staffId",
        sickDays: {
          $sum: { $cond: [{ $eq: ["$leaveType", LeaveType.SICK] }, "$totalDays", 0] },
        },
        sickSpells: {
          $sum: { $cond: [{ $eq: ["$leaveType", LeaveType.SICK] }, 1, 0] },
        },
        absenceDays: {
          $sum: {
            $cond: [{ $eq: ["$leaveType", LeaveType.ABSENCE] }, "$totalDays", 0],
          },
        },
      },
    },
  ]);
  return {
    sickness: {
      episodes: row?.sickSpells || 0,
      days: row?.sickDays || 0,
      windowMonths: 12,
    },
    absenceScore: row?.absenceDays || 0,
  };
};

const documentsToSign = async ({ organizationId, branchId, staffId }) => {
  const [row] = await Document.aggregate([
    {
      $match: {
        organizationId,
        requiresSignature: true,
        audiences: DocumentAudience.STAFF,
        $or: [{ branchId }, { branchId: null }],
        $and: [signerMatch(staffId, branchId)],
      },
    },
    {
      $lookup: {
        from: DocumentSignature.collection.name,
        localField: "currentVersionId",
        foreignField: "documentVersionId",
        as: "signatures",
      },
    },
    { $match: { "signatures.signerStaffId": { $ne: staffId } } },
    { $count: "count" },
  ]);
  return row?.count ?? 0;
};

const meetingsOf = (model, organizationId, staffId) =>
  model
    .find({
      organizationId,
      staffId,
      status: { $ne: ComplianceMeetingStatus.CANCELLED },
    })
    .select("status completedAt scheduledAt kind")
    .sort({ completedAt: -1, scheduledAt: -1 })
    .lean();

const assignmentRows = (organizationId, staffId) =>
  RequirementAssignment.aggregate([
    { $match: { organizationId, staffId } },
    {
      $lookup: {
        from: Requirement.collection.name,
        localField: "requirementId",
        foreignField: "_id",
        pipeline: [
          {
            $project: {
              name: 1,
              type: 1,
              renewalMonths: 1,
              firstCompletionDays: 1,
              amberDaysOverride: 1,
            },
          },
          { $limit: 1 },
        ],
        as: "requirement",
      },
    },
    { $unwind: "$requirement" },
    {
      $lookup: {
        from: RequirementRecord.collection.name,
        let: { assignmentId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$assignmentId", "$$assignmentId"] } } },
          { $sort: { completedAt: -1 } },
          { $limit: 1 },
        ],
        as: "latest",
      },
    },
  ]);

const competencyItems = (assignments, amberDays) =>
  assignments
    .filter((row) => row.requirement?.type === RequirementType.COMPETENCY)
    .map((row) => {
      const cell = cellFromDates({
        assignment: row,
        latest: row.latest?.[0] || null,
        requirement: row.requirement,
        orgAmberDays: amberDays,
      });
      return {
        assignmentId: row._id,
        name: row.requirement?.name || "",
        status: CELL_STATUS[cell.status] || cell.status,
        rank: URGENCY.indexOf(cell.status),
        dueAt: cell.dueDate,
        completedAt: cell.completedAt,
        validTo: cell.expiresAt,
      };
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ rank, ...row }) => row);

const overdueSinceOf = ({ staff, standing, timezone }) => {
  if (standing.badge !== "overdue" || !staff.startDate) return null;
  return moment
    .tz(staff.startDate, timezone)
    .add((standing.completed + 1) * standing.intervalMonths, "months")
    .toDate();
};

const monthInCycle = (startDate, timezone, now) => {
  if (!startDate) return null;
  const start = moment.tz(startDate, timezone).startOf("day");
  const today = moment.tz(now, timezone).startOf("day");
  const months = Math.max(0, today.diff(start, "months"));
  return (months % 12) + 1;
};

const getStaffOverview = async ({
  actor,
  organizationId,
  staffId,
  now = new Date(),
}) => {
  const orgOid = toOid(organizationId, "invalid_organization_id");
  const staffOid = toOid(staffId, "invalid_staff_profile_id");
  const staff = await loadStaff(staffOid, orgOid);
  await assertCanView({ actor, organizationId, staff });

  const organization = await Organization.findById(orgOid)
    .select("settings moduleAccess")
    .lean();
  if (!organization) throw new AppError("organization_not_found", 404);

  const timezone = staff.timezone || DEFAULT_TZ;
  const leaveOn = moduleOn(organization, ModuleSlug.LEAVE);
  const docsOn = moduleOn(organization, ModuleSlug.DOCUMENTS_ESIGN);
  const attendanceOn = moduleOn(organization, ModuleSlug.SIGN_IN_ATTENDANCE);

  const [workedHours, holiday, scores, unsigned, supervisions, appraisals, assignments, pendingEvidence] =
    await Promise.all([
      attendanceOn ? weekHours({ staffId: staff._id, timezone, now }) : null,
      leaveOn ? holidayOf({ staff, organization }) : null,
      leaveOn ? leaveScoresOf(staff._id, now) : null,
      docsOn
        ? documentsToSign({
            organizationId: orgOid,
            branchId: staff.branchId,
            staffId: staff._id,
          })
        : null,
      meetingsOf(SupervisionRecord, orgOid, staff._id),
      meetingsOf(AppraisalRecord, orgOid, staff._id),
      assignmentRows(orgOid, staff._id),
      RequirementEvidenceRequest.find({
        organizationId: orgOid,
        staffId: staff._id,
        status: EvidenceRequestStatus.PENDING,
      })
        .select("assignmentId requirementId submittedAt notes documents")
        .sort({ submittedAt: -1 })
        .lean(),
    ]);

  const intervals = effectiveIntervals(staff, organization.settings || {});
  const amberDays = organization.settings?.amberDays ?? null;
  const supervision = supervisionStanding({
    startDate: staff.startDate,
    intervalMonths: intervals.supervisionMonths,
    meetings: supervisions,
    timezone,
    checkDate: now,
  });
  const appraisalMeetings = appraisals.filter(
    (meeting) =>
      meeting.status === ComplianceMeetingStatus.SCHEDULED ||
      (meeting.status === ComplianceMeetingStatus.COMPLETED &&
        meeting.kind !== AppraisalKind.OTHER),
  );
  const appraisal = supervisionStanding({
    startDate: staff.startDate,
    intervalMonths: intervals.appraisalMonths,
    meetings: appraisalMeetings,
    timezone,
    checkDate: now,
  });

  const supervisionScore = meetingScore(supervision);
  const photoUrl = staff.photoUrl || staff.profileIcon || "";
  const name = staff.name || "";
  const cycleMonth = monthInCycle(staff.startDate, timezone, now);
  const nameByAssignment = new Map(
    assignments.map((item) => [String(item._id), item.requirement?.name || ""]),
  );

  return {
    staff: {
      staffId: staff._id,
      name,
      email: staff.email || "",
      initials: initialsOf(name),
      photoUrl,
      jobTitleId: staff.jobTitleId || null,
      jobTitle: staff.jobTitle || "",
      siteName: staff.siteName || "",
      startDate: staff.startDate || null,
      phone: staff.phone || "",
      employeeCode: staff.employeeCode || "",
      emergencyContactName: staff.emergencyContactName || "",
      emergencyContactPhone: staff.emergencyContactPhone || "",
      ward: staff.ward || "",
      locationLabel: staff.locationLabel || "",
    },
    thisWeek: {
      workedHours,
      contractedHours: Number(staff.contractedWeeklyHours || FULL_TIME_WEEKLY_HOURS),
    },
    holiday,
    sickness: scores?.sickness || null,
    absenceScore: scores ? scores.absenceScore : null,
    scores: {
      supervision: supervisionScore,
      appraisal: meetingScore(appraisal),
      competency: scoreAssignments(
        assignments,
        RequirementType.COMPETENCY,
        amberDays,
      ),
      training: scoreAssignments(assignments, RequirementType.TRAINING, amberDays),
    },
    competencies: {
      pendingEvidence: pendingEvidence.map((row) => ({
        evidenceRequestId: row._id,
        assignmentId: row.assignmentId,
        requirementId: row.requirementId,
        name: nameByAssignment.get(String(row.assignmentId)) || "",
        notes: row.notes || "",
        submittedAt: row.submittedAt,
        documents: shapeFiles(row.documents),
      })),
      items: competencyItems(assignments, amberDays),
    },
    supervision: {
      ...supervisionScore,
      scheduledSupervisionId:
        supervisions.find(
          (meeting) => meeting.status === ComplianceMeetingStatus.SCHEDULED,
        )?._id || null,
      overdueSince: overdueSinceOf({ staff, standing: supervision, timezone }),
      monthInCycle: cycleMonth,
      proRated: cycleMonth != null && cycleMonth < 12,
    },
    documents: docsOn ? { toSign: unsigned } : null,
  };
};

module.exports = { getStaffOverview };
