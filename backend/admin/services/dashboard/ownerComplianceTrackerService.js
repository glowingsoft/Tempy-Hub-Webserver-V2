const mongoose = require("mongoose");
const { AppError } = require("@services/_errors/AppError");
const { toObjectId } = require("@appServices/family/familyPipeline");
const { generateMeta } = require("@utils/responseUtil");
const { getFullImageUrl } = require("@utils/imageHelper");
const { Branch } = require("@models/Branch");
const { Department } = require("@models/Department");
const { JobTitle } = require("@models/JobTitle");
const { StaffProfile } = require("@models/StaffProfile");
const { User } = require("@models/UserModel");
const {
  StaffProfileStatus,
  RequirementType,
  RequirementCellStatus,
  ComplianceMeetingStatus,
  AppraisalKind,
} = require("@models/domainEnums");
const {
  complianceSnapshot,
  parseOwnerPeriod,
  dashboardRange,
} = require("./ownerDashboardService");

const TRACKERS = [
  { key: "supervision", label: "Supervision" },
  { key: "appraisal", label: "Appraisal" },
  { key: "competency", label: "Competencies" },
  { key: "training", label: "Training" },
];
const TRACKER_KEYS = TRACKERS.map((row) => row.key);
const LABEL_RANK = { overdue: 0, dueSoon: 1, inDate: 2, notYetDue: 3 };

const percentOf = (done, expected) =>
  expected > 0 ? Math.min(100, Math.round((done / expected) * 100)) : 0;

const parseId = (value, errorKey) => {
  if (value == null || String(value).trim() === "") return null;
  if (!mongoose.Types.ObjectId.isValid(String(value))) {
    throw new AppError(errorKey, 400);
  }
  return toObjectId(value);
};

const parseTracker = (value) => {
  const key = String(value || "").trim();
  if (!key || key === "all") return "all";
  if (!TRACKER_KEYS.includes(key)) throw new AppError("invalid_compliance_tab", 400);
  return key;
};

const meetingLabel = (standing) => {
  if (!standing || standing.required === 0 || standing.badge === "notYetDue") {
    return "notYetDue";
  }
  if (standing.badge === "overdue") return "overdue";
  if (standing.badge === "dueSoon" || standing.badge === "booked") return "dueSoon";
  return "inDate";
};

const cellLabel = (cell) => {
  if (!cell?.expected) return "notYetDue";
  if (cell.status === RequirementCellStatus.EXPIRED) return "overdue";
  if (cell.status === RequirementCellStatus.DUE_SOON) return "dueSoon";
  if (cell.status === RequirementCellStatus.VALID) return "inDate";
  return "notYetDue";
};

const worstLabel = (labels) =>
  labels.sort((a, b) => LABEL_RANK[a] - LABEL_RANK[b])[0] || "notYetDue";

const inPeriod = (date, range) => {
  if (!date) return false;
  const at = new Date(date);
  return at >= range.start && at < range.end;
};

const completedStaffIds = (rows, pick) => {
  const ids = new Set();
  rows.forEach((row) => {
    if (pick(row)) ids.add(String(row.staffId));
  });
  return ids;
};

const requirementLabel = (cells) => {
  const expected = cells.filter((row) => row.cell?.expected);
  if (!expected.length) return "notYetDue";
  return worstLabel(expected.map((row) => cellLabel(row.cell)));
};

const headcountScore = (completed, label) => ({
  done: completed ? 1 : 0,
  expected: 1,
  percent: completed ? 100 : 0,
  label,
  overdueItems: label === "overdue" ? 1 : 0,
  notYetDue: label === "notYetDue" ? 1 : 0,
});

const emptyScore = () => ({
  done: 0,
  expected: 0,
  percent: 0,
  label: "notYetDue",
  overdueItems: 0,
  notYetDue: 0,
});

const emptyPayload = (scope, page, limit) => ({
  data: {
    scope,
    summary: {
      staffInTracker: 0,
      overallPercent: 0,
      overdueItems: 0,
      notYetDue: 0,
    },
    trackers: Object.fromEntries(
      TRACKERS.map(({ key, label }) => [
        key,
        { percent: 0, label },
      ]),
    ),
    completionByTracker: TRACKERS.map(({ key, label }) => ({
      key,
      label,
      percent: 0,
    })),
    completionByDepartment: [],
    staff: [],
  },
  meta: generateMeta(page, limit, 0),
});

const loadMembers = async ({
  organizationId,
  branchId,
  departmentId,
  keyword,
  range,
}) => {
  const userMatch = [];
  const term = String(keyword || "").trim();
  if (term) {
    const regex = {
      $regex: term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      $options: "i",
    };
    userMatch.push({
      $match: { $or: [{ name: regex }, { email: regex }] },
    });
  }

  return StaffProfile.aggregate([
    {
      $match: {
        organizationId,
        status: StaffProfileStatus.ACTIVE,
        $or: [{ startDate: null }, { startDate: { $lt: range.end } }],
        ...(branchId ? { branchId } : {}),
        ...(departmentId ? { departmentIds: departmentId } : {}),
      },
    },
    {
      $lookup: {
        from: User.collection.name,
        localField: "userId",
        foreignField: "_id",
        pipeline: [...userMatch, { $project: { name: 1, email: 1, profileIcon: 1 } }],
        as: "user",
      },
    },
    ...(term ? [{ $match: { user: { $ne: [] } } }] : []),
    { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        jobTitleId: 1,
        departmentIds: 1,
        branchId: 1,
        startDate: 1,
        name: { $ifNull: ["$user.name", ""] },
        email: { $ifNull: ["$user.email", ""] },
        photoUrl: {
          $cond: [
            { $gt: [{ $strLenCP: { $ifNull: ["$photoUrl", ""] } }, 0] },
            "$photoUrl",
            { $ifNull: ["$user.profileIcon", ""] },
          ],
        },
      },
    },
    { $sort: { name: 1, _id: 1 } },
  ]);
};

const getComplianceTrackers = async ({
  organizationId,
  branchId: requestedBranchId,
  departmentId: requestedDepartmentId,
  keyword,
  tracker: requestedTracker,
  period: requestedPeriod,
  page,
  limit,
  skip,
  now = new Date(),
}) => {
  const organization = toObjectId(organizationId);
  const period = parseOwnerPeriod(requestedPeriod);
  const range = dashboardRange(period, now);
  const branchId = parseId(requestedBranchId, "invalid_branch_id");
  const departmentId = parseId(requestedDepartmentId, "invalid_department_id");
  parseTracker(requestedTracker);

  if (branchId) {
    const site = await Branch.exists({ _id: branchId, organizationId: organization });
    if (!site) throw new AppError("branch_not_found", 404);
  }
  if (departmentId) {
    const department = await Department.exists({
      _id: departmentId,
      organizationId: organization,
    });
    if (!department) throw new AppError("department_not_found", 404);
  }

  const scope = {
    period,
    range: { start: range.start, end: range.end },
    branchId: branchId || null,
    departmentId: departmentId || null,
    keyword: String(keyword || "").trim() || null,
  };

  const members = await loadMembers({
    organizationId: organization,
    branchId,
    departmentId,
    keyword,
    range,
  });
  if (!members.length) return emptyPayload(scope, page, limit);

  const branches = await Branch.find(
    branchId ? { _id: branchId } : { organizationId: organization },
  )
    .select("timezone")
    .lean();
  const branchZones = new Map(
    branches.map((row) => [String(row._id), row.timezone]),
  );

  const snapshot = await complianceSnapshot({
    organization,
    branchZones,
    now,
    branchId,
    staffIds: members.map((row) => row._id),
  });

  const standingByStaff = {
    supervision: new Map(
      snapshot.detail.staff.map((member, index) => [
        String(member._id),
        snapshot.detail.supervisionStandings[index],
      ]),
    ),
    appraisal: new Map(
      snapshot.detail.staff.map((member, index) => [
        String(member._id),
        snapshot.detail.appraisalStandings[index],
      ]),
    ),
  };
  const cellsByStaff = new Map();
  snapshot.detail.cells.forEach((row) => {
    const key = String(row.staffId);
    cellsByStaff.set(key, [...(cellsByStaff.get(key) || []), row]);
  });

  const departmentIds = [
    ...new Set(members.flatMap((row) => (row.departmentIds || []).map(String))),
  ];
  const jobTitleIds = [
    ...new Set(members.map((row) => row.jobTitleId).filter(Boolean).map(String)),
  ];
  const [departments, jobTitles] = await Promise.all([
    departmentIds.length
      ? Department.find({ _id: { $in: departmentIds } }).select("name").lean()
      : [],
    jobTitleIds.length
      ? JobTitle.find({ _id: { $in: jobTitleIds } }).select("name").lean()
      : [],
  ]);
  const departmentName = new Map(
    departments.map((row) => [String(row._id), row.name]),
  );
  const jobTitleName = new Map(
    jobTitles.map((row) => [String(row._id), row.name]),
  );

  const scoresByKey = Object.fromEntries(
    TRACKERS.map(({ key }) => [key, { done: 0, expected: 0 }]),
  );
  const departmentTotals = new Map();
  let overdueItems = 0;
  let notYetDue = 0;
  let overallDone = 0;
  let overallExpected = 0;

  const supervisionDone = completedStaffIds(
    snapshot.detail.supervisions || [],
    (row) =>
      row.status === ComplianceMeetingStatus.COMPLETED &&
      inPeriod(row.completedAt, range),
  );
  const appraisalDone = completedStaffIds(
    snapshot.detail.appraisals || [],
    (row) =>
      row.status === ComplianceMeetingStatus.COMPLETED &&
      row.kind !== AppraisalKind.OTHER &&
      inPeriod(row.completedAt, range),
  );
  const competencyDone = completedStaffIds(
    (snapshot.detail.cells || []).filter(
      (row) => row.type === RequirementType.COMPETENCY,
    ),
    (row) => inPeriod(row.cell?.completedAt, range),
  );
  const trainingDone = completedStaffIds(
    (snapshot.detail.cells || []).filter(
      (row) => row.type === RequirementType.TRAINING,
    ),
    (row) => inPeriod(row.cell?.completedAt, range),
  );

  const staffRows = members.map((member) => {
    const id = String(member._id);
    const cells = cellsByStaff.get(id) || [];
    const competencyCells = cells.filter(
      (row) => row.type === RequirementType.COMPETENCY,
    );
    const trainingCells = cells.filter(
      (row) => row.type === RequirementType.TRAINING,
    );
    const scores = {
      supervision: headcountScore(
        supervisionDone.has(id),
        meetingLabel(standingByStaff.supervision.get(id)),
      ),
      appraisal: headcountScore(
        appraisalDone.has(id),
        meetingLabel(standingByStaff.appraisal.get(id)),
      ),
      competency: headcountScore(
        competencyDone.has(id),
        requirementLabel(competencyCells),
      ),
      training: headcountScore(
        trainingDone.has(id),
        requirementLabel(trainingCells),
      ),
    };

    let done = 0;
    let expected = 0;
    TRACKER_KEYS.forEach((key) => {
      const score = scores[key] || emptyScore();
      done += score.done;
      expected += score.expected;
      overdueItems += score.overdueItems;
      notYetDue += score.notYetDue;
      scoresByKey[key].done += score.done;
      scoresByKey[key].expected += score.expected;
    });
    overallDone += done;
    overallExpected += expected;

    const deptLabel = (member.departmentIds || [])
      .map((deptId) => departmentName.get(String(deptId)))
      .filter(Boolean)
      .join(", ");
    const role = jobTitleName.get(String(member.jobTitleId)) || "";
    (member.departmentIds || []).forEach((deptId) => {
      const name = departmentName.get(String(deptId));
      if (!name) return;
      const row = departmentTotals.get(String(deptId)) || {
        departmentId: deptId,
        name,
        done: 0,
        expected: 0,
        staffCount: 0,
      };
      row.done += done;
      row.expected += expected;
      row.staffCount += 1;
      departmentTotals.set(String(deptId), row);
    });

    return {
      staffId: member._id,
      name: member.name,
      email: member.email,
      photoUrl: getFullImageUrl(member.photoUrl),
      department: deptLabel,
      jobTitle: role,
      supervision: {
        label: scores.supervision.label,
        percent: scores.supervision.percent,
      },
      appraisal: {
        label: scores.appraisal.label,
        percent: scores.appraisal.percent,
      },
      competency: {
        label: scores.competency.label,
        percent: scores.competency.percent,
      },
      training: {
        label: scores.training.label,
        percent: scores.training.percent,
      },
      individualPercent: percentOf(done, expected),
    };
  });

  const completionByTracker = TRACKERS.map(({ key, label }) => ({
    key,
    label,
    percent: percentOf(scoresByKey[key].done, scoresByKey[key].expected),
  }));

  return {
    data: {
      scope,
      summary: {
        staffInTracker: members.length,
        overallPercent: percentOf(overallDone, overallExpected),
        overdueItems,
        notYetDue,
      },
      trackers: Object.fromEntries(
        completionByTracker.map((row) => [
          row.key,
          { percent: row.percent, label: row.label },
        ]),
      ),
      completionByTracker,
      completionByDepartment: [...departmentTotals.values()]
        .map((row) => ({
          departmentId: row.departmentId,
          name: row.name,
          percent: percentOf(row.done, row.expected),
          staffCount: row.staffCount,
        }))
        .sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name)),
      staff: staffRows.slice(skip, skip + limit),
    },
    meta: generateMeta(page, limit, members.length),
  };
};

module.exports = { getComplianceTrackers };
