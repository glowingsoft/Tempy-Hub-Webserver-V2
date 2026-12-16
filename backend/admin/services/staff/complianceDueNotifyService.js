const moment = require("moment-timezone");
const { StaffProfile } = require("@models/StaffProfile");
const { Organization } = require("@models/Organization");
const { Branch } = require("@models/Branch");
const { SupervisionRecord } = require("@models/SupervisionRecord");
const { AppraisalRecord } = require("@models/AppraisalRecord");
const { RequirementAssignment } = require("@models/RequirementAssignment");
const { Requirement } = require("@models/Requirement");
const { RequirementRecord } = require("@models/RequirementRecord");
const { NotificationExp, NotificationTypes } = require("@models/Notifications");
const {
  StaffProfileStatus,
  ComplianceMeetingStatus,
  AppraisalKind,
  RequirementCellStatus,
} = require("@models/domainEnums");
const { supervisionStanding, DEFAULT_TZ } = require("@adminServices/supervision/supervisionSchedule");
const { effectiveIntervals } = require("@adminServices/appraisal/cycle");
const { cellFromDates } = require("@adminServices/requirements/requirementDates");
const { notifyStaff } = require("./staffNotify");

const DUE_BADGES = new Set(["overdue", "dueSoon"]);

const dayStartLondon = (now) =>
  moment.tz(now, DEFAULT_TZ).startOf("day").toDate();

const sentKey = (type, objectType, objectId) =>
  `${type}:${objectType}:${objectId}`;

const loadSentToday = async (now) => {
  const rows = await NotificationExp.find({
    type: {
      $in: [NotificationTypes.MEETING_DUE, NotificationTypes.REQUIREMENT_DUE],
    },
    createdAt: { $gte: dayStartLondon(now) },
  })
    .select("type objectType objectId")
    .lean();
  return new Set(
    rows.map((row) => sentKey(row.type, row.objectType, row.objectId)),
  );
};

const groupByStaff = (rows) => {
  const map = new Map();
  rows.forEach((row) => {
    const key = String(row.staffId);
    map.set(key, [...(map.get(key) || []), row]);
  });
  return map;
};

const alertIfNew = async ({ seen, type, objectType, objectId, staffId, reportsToStaffId, title, body }) => {
  const key = sentKey(type, objectType, objectId);
  if (seen.has(key)) return;
  seen.add(key);
  await notifyStaff({
    staffId,
    type,
    objectId,
    objectType,
    title,
    body,
  });
  if (reportsToStaffId && String(reportsToStaffId) !== String(staffId)) {
    await notifyStaff({
      staffId: reportsToStaffId,
      type,
      objectId,
      objectType,
      title,
      body: `Your team member: ${body}`,
    });
  }
};

const alertOrg = async ({ organizationId, now, seen }) => {
  const staff = await StaffProfile.find({
    organizationId,
    status: StaffProfileStatus.ACTIVE,
  })
    .select(
      "userId branchId startDate supervisionIntervalMonths appraisalIntervalMonths reportsToStaffId employeeCode",
    )
    .lean();
  if (!staff.length) return;

  const staffIds = staff.map((row) => row._id);
  const branchIds = [...new Set(staff.map((row) => String(row.branchId)))];

  const [org, branches, supervisions, appraisals, assignments] =
    await Promise.all([
      Organization.findById(organizationId).select("settings").lean(),
      Branch.find({ _id: { $in: branchIds } }).select("timezone").lean(),
      SupervisionRecord.find({
        organizationId,
        staffId: { $in: staffIds },
        status: { $ne: ComplianceMeetingStatus.CANCELLED },
      })
        .select("staffId status completedAt scheduledAt")
        .lean(),
      AppraisalRecord.find({
        organizationId,
        staffId: { $in: staffIds },
        status: { $ne: ComplianceMeetingStatus.CANCELLED },
      })
        .select("staffId status completedAt scheduledAt kind")
        .lean(),
      RequirementAssignment.find({
        organizationId,
        staffId: { $in: staffIds },
      })
        .select("staffId requirementId assignedAt dueDate")
        .lean(),
    ]);

  const zones = new Map(
    branches.map((row) => [String(row._id), row.timezone || DEFAULT_TZ]),
  );
  const settings = org?.settings || {};
  const bySupervision = groupByStaff(supervisions);
  const byAppraisal = groupByStaff(
    appraisals.filter(
      (row) =>
        row.status === ComplianceMeetingStatus.SCHEDULED ||
        (row.status === ComplianceMeetingStatus.COMPLETED &&
          row.kind !== AppraisalKind.OTHER),
    ),
  );

  const requirementIds = [
    ...new Set(assignments.map((row) => String(row.requirementId))),
  ];
  const assignmentIds = assignments.map((row) => row._id);
  const [requirements, records] = await Promise.all([
    requirementIds.length
      ? Requirement.find({ _id: { $in: requirementIds } })
          .select("name firstCompletionDays amberDaysOverride createdAt")
          .lean()
      : [],
    assignmentIds.length
      ? RequirementRecord.find({ assignmentId: { $in: assignmentIds } })
          .select("assignmentId completedAt expiresAt")
          .lean()
      : [],
  ]);
  const requirementById = new Map(
    requirements.map((row) => [String(row._id), row]),
  );
  const latestByAssignment = new Map();
  records.forEach((row) => {
    const key = String(row.assignmentId);
    const prev = latestByAssignment.get(key);
    if (!prev || row.completedAt > prev.completedAt) {
      latestByAssignment.set(key, row);
    }
  });

  for (const member of staff) {
    const tz = zones.get(String(member.branchId)) || DEFAULT_TZ;
    const intervals = effectiveIntervals(member, settings);
    const code = member.employeeCode || "Staff";
    const supervision = supervisionStanding({
      startDate: member.startDate,
      intervalMonths: intervals.supervisionMonths,
      meetings: bySupervision.get(String(member._id)) || [],
      checkDate: now,
      timezone: tz,
    });
    if (DUE_BADGES.has(supervision.badge)) {
      await alertIfNew({
        seen,
        type: NotificationTypes.MEETING_DUE,
        objectType: "supervision",
        objectId: member._id,
        staffId: member._id,
        reportsToStaffId: member.reportsToStaffId,
        title:
          supervision.badge === "overdue"
            ? "Supervision overdue"
            : "Supervision due soon",
        body:
          supervision.badge === "overdue"
            ? `${code}: supervision is overdue.`
            : `${code}: supervision is due soon.`,
      });
    }

    const appraisal = supervisionStanding({
      startDate: member.startDate,
      intervalMonths: intervals.appraisalMonths,
      meetings: byAppraisal.get(String(member._id)) || [],
      checkDate: now,
      timezone: tz,
    });
    if (DUE_BADGES.has(appraisal.badge)) {
      await alertIfNew({
        seen,
        type: NotificationTypes.MEETING_DUE,
        objectType: "appraisal",
        objectId: member._id,
        staffId: member._id,
        reportsToStaffId: member.reportsToStaffId,
        title:
          appraisal.badge === "overdue"
            ? "Appraisal overdue"
            : "Appraisal due soon",
        body:
          appraisal.badge === "overdue"
            ? `${code}: appraisal is overdue.`
            : `${code}: appraisal is due soon.`,
      });
    }

    const dueCells = assignments.filter(
      (row) => String(row.staffId) === String(member._id),
    );
    const hot = dueCells.some((row) => {
      const requirement = requirementById.get(String(row.requirementId));
      if (!requirement) return false;
      const cell = cellFromDates({
        assignment: row,
        latest: latestByAssignment.get(String(row._id)),
        requirement,
        orgAmberDays: settings.amberDays ?? null,
        today: now,
      });
      return (
        cell.status === RequirementCellStatus.EXPIRED ||
        cell.status === RequirementCellStatus.DUE_SOON
      );
    });
    if (hot) {
      await alertIfNew({
        seen,
        type: NotificationTypes.REQUIREMENT_DUE,
        objectType: "requirement",
        objectId: member._id,
        staffId: member._id,
        reportsToStaffId: member.reportsToStaffId,
        title: "Training or competency due",
        body: `${code}: a training or competency item is due or expired.`,
      });
    }
  }
};

const runComplianceDueAlerts = async (now = new Date()) => {
  const seen = await loadSentToday(now);
  const organizationIds = await StaffProfile.distinct("organizationId", {
    status: StaffProfileStatus.ACTIVE,
  });
  for (const organizationId of organizationIds) {
    await alertOrg({ organizationId, now, seen });
  }
};

module.exports = { runComplianceDueAlerts };
