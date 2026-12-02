const moment = require("moment-timezone");
const { toObjectId } = require("@appServices/family/familyPipeline");
const { AppError } = require("@services/_errors/AppError");
const { Organization } = require("@models/Organization");
const { StaffProfile } = require("@models/StaffProfile");
const { AttendanceDay } = require("@models/AttendanceDay");
const { LeaveEntitlement } = require("@models/LeaveEntitlement");
const { Shift } = require("@models/Shift");
const {
  MembershipRole,
  ShiftStatus,
  StaffProfileStatus,
  LeaveType,
  ModuleSlug,
  PresenceStatus,
} = require("@models/domainEnums");
const { actorStanding } = require("@adminServices/staff/staffAccess");
const {
  loadTimezone,
  resolvePeriod,
} = require("@adminServices/teamLive/teamLiveService");
const { entitlementYearFromDate } = require("@adminServices/leave/leaveService");

const NEXT_WINDOW_DAYS = 14;
const NEXT_SHIFT_CAP = 14;

const hours = (minutes) => Math.round((minutes / 60) * 10) / 10;

const utcDay = (dayMoment) =>
  new Date(`${dayMoment.format("YYYY-MM-DD")}T00:00:00.000Z`);

const remainingDaysOf = (entitlement) => {
  if (!entitlement) return 0;
  return (
    entitlement.entitlementDays +
    entitlement.carriedOverDays -
    entitlement.takenDays -
    entitlement.pendingDays
  );
};

const leaveModuleOn = (organization) => {
  const entry = (organization?.moduleAccess || []).find(
    (row) => row.moduleSlug === ModuleSlug.LEAVE
  );
  return Boolean(
    entry?.enabled &&
      (!entry.expiresAt || new Date(entry.expiresAt) > new Date())
  );
};

const formatDays = (value) => {
  const n = Math.round(Number(value) * 10) / 10;
  return Number.isInteger(n) ? String(n) : String(n);
};

const soFarMinutesOf = (rows, now) =>
  rows.reduce((sum, row) => {
    const open =
      !row.clockOutAt && row.presenceStatus !== PresenceStatus.CHECKED_OUT;
    const value = open
      ? Math.max(0, Math.round((now - new Date(row.clockInAt)) / 60000))
      : row.workedMinutes || 0;
    return sum + value;
  }, 0);

const getOwnShifts = async ({ actor, organizationId, now = new Date() }) => {
  const standing = await actorStanding(actor, organizationId);
  if (standing.role !== MembershipRole.LINE_MANAGER) {
    throw new AppError("insufficient_role", 403);
  }
  if (!standing.branchId) throw new AppError("branch_scope_required", 400);

  const orgOid = toObjectId(organizationId);
  const [tz, profile, organization] = await Promise.all([
    loadTimezone(standing),
    StaffProfile.findOne({
      userId: actor._id,
      organizationId: orgOid,
      status: StaffProfileStatus.ACTIVE,
    })
      .select("_id")
      .lean(),
    Organization.findById(orgOid).select("moduleAccess").lean(),
  ]);
  if (!profile) throw new AppError("staff_profile_not_found", 404);

  const week = resolvePeriod("weekly", tz);
  const upcomingTo = moment
    .tz(now, tz)
    .add(NEXT_WINDOW_DAYS, "days")
    .endOf("day")
    .toDate();
  const year = entitlementYearFromDate(now);
  const staffId = profile._id;

  const [shiftFacet, attendanceRows, entitlement] = await Promise.all([
    Shift.aggregate([
      {
        $match: {
          staffId,
          status: { $in: [ShiftStatus.SCHEDULED, ShiftStatus.COMPLETED] },
          $or: [
            {
              startsAt: { $lte: week.to.toDate() },
              endsAt: { $gte: week.from.toDate() },
            },
            {
              status: ShiftStatus.SCHEDULED,
              startsAt: { $gte: now, $lte: upcomingTo },
            },
          ],
        },
      },
      {
        $facet: {
          next: [
            {
              $match: {
                status: ShiftStatus.SCHEDULED,
                startsAt: { $gte: now, $lte: upcomingTo },
              },
            },
            { $sort: { startsAt: 1 } },
            {
              $addFields: {
                date: {
                  $dateToString: {
                    format: "%Y-%m-%d",
                    date: "$startsAt",
                    timezone: tz,
                  },
                },
              },
            },
            {
              $group: {
                _id: "$date",
                shiftId: { $first: "$_id" },
                startsAt: { $first: "$startsAt" },
                endsAt: { $first: "$endsAt" },
              },
            },
            { $sort: { _id: 1 } },
            { $limit: NEXT_SHIFT_CAP },
          ],
          weekHours: [
            {
              $match: {
                startsAt: { $lte: week.to.toDate() },
                endsAt: { $gte: week.from.toDate() },
              },
            },
            {
              $group: {
                _id: null,
                minutes: {
                  $sum: {
                    $divide: [{ $subtract: ["$endsAt", "$startsAt"] }, 60000],
                  },
                },
              },
            },
          ],
        },
      },
    ]),
    AttendanceDay.find({
      staffId,
      workDate: { $gte: utcDay(week.from), $lte: utcDay(week.to) },
    })
      .select("workedMinutes clockInAt clockOutAt presenceStatus")
      .lean(),
    LeaveEntitlement.findOne({
      staffId,
      year,
      leaveType: LeaveType.ANNUAL,
    }).lean(),
  ]);

  const facet = shiftFacet[0] || {};
  const soFarHours = hours(soFarMinutesOf(attendanceRows, now));
  const wholeWeekHours = hours(facet.weekHours?.[0]?.minutes || 0);
  const remainingDays = remainingDaysOf(entitlement);
  const entitlementDays = entitlement?.entitlementDays || 0;

  return {
    nextShifts: {
      items: (facet.next || []).map((row) => ({
        shiftId: String(row.shiftId),
        date: row._id,
        weekday: moment.tz(row._id, "YYYY-MM-DD", tz).format("ddd"),
        startsAt: row.startsAt,
        endsAt: row.endsAt,
      })),
    },
    thisWeek: {
      from: week.from.format("YYYY-MM-DD"),
      to: week.to.format("YYYY-MM-DD"),
      soFarHours,
      wholeWeekHours,
      soFarPercent: wholeWeekHours
        ? Math.min(100, Math.round((soFarHours / wholeWeekHours) * 100))
        : 0,
      wholeWeekPercent: wholeWeekHours ? 100 : 0,
    },
    holiday: {
      leaveType: LeaveType.ANNUAL,
      year,
      remainingDays,
      entitlementDays,
      label: `${formatDays(remainingDays)} of ${formatDays(entitlementDays)} days`,
      canRequestLeave: leaveModuleOn(organization),
    },
  };
};

module.exports = { getOwnShifts };
