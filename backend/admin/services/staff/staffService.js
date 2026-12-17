const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const { Department } = require("@models/Department");
const { JobTitle } = require("@models/JobTitle");
const { StaffProfile } = require("@models/StaffProfile");
const { Membership } = require("@models/Membership");
const { User } = require("@models/UserModel");
const { Organization } = require("@models/Organization");
const { Branch } = require("@models/Branch");
const {
  paginateWithFacet,
  keywordOr,
  facetCount,
  allCountFacet,
  countsFromGroupRows,
} = require("@utils/paginate");
const { generateMeta } = require("@utils/responseUtil");
const { AppError } = require("@services/_errors/AppError");
const { sendTransactionalEmail } = require("@utils/mailer");
const { staffKioskPinEmailTemplate } = require("@utils/emailTemplates");
const {
  JobTitleLevel,
  StaffProfileStatus,
  ActiveInactiveStatus,
  MembershipRole,
} = require("@models/domainEnums");
const {
  actorStanding,
  assertMayManageStaff,
  assertBranchInOrganization,
  scopeBranchFilter,
  duplicateKey,
  applyLineManagerStaffScope,
  resolveSubordinateStaffIds,
  assertRoleMayHaveStaffProfile,
  roleRequiresJobTitle,
  parseAllowDeviceCheckIn,
} = require("./staffAccess");
const {
  hasComplianceFields,
  applyComplianceFields,
} = require("./complianceSettings");

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const notifyStaffKioskPin = ({ userId, organizationId, branchId, pin }) => {
  const code = String(pin || "");
  if (!userId || !/^\d{4,8}$/.test(code)) return;

  Promise.all([
    User.findById(userId).select("email name").lean(),
    Organization.findById(organizationId).select("name").lean(),
    Branch.findById(branchId).select("name").lean(),
  ])
    .then(([user, organization, branch]) => {
      const to = String(user?.email || "").trim();
      if (!to) return null;
      const organizationName = organization?.name || "";
      const branchName = branch?.name || "";
      return sendTransactionalEmail({
        to,
        subject: `Your kiosk PIN for ${branchName || organizationName}`,
        html: staffKioskPinEmailTemplate({
          staffName: user?.name || "",
          organizationName,
          branchName,
          pin: code,
        }),
        previewUrl: code,
      });
    })
    .catch(() => {});
};

const trimmedOrEmpty = (value) =>
  value == null ? "" : String(value).trim();

const applyEmergencyContact = (target, { emergencyContactName, emergencyContactPhone }) => {
  if (emergencyContactName !== undefined) {
    target.emergencyContactName = trimmedOrEmpty(emergencyContactName);
  }
  if (emergencyContactPhone !== undefined) {
    target.emergencyContactPhone = trimmedOrEmpty(emergencyContactPhone);
  }
};

const organizationSummary = (organization) =>
  organization
    ? {
        _id: organization._id,
        name: organization.name,
        status: organization.status,
      }
    : null;

const branchSummary = (branch) =>
  branch
    ? {
        _id: branch._id,
        name: branch.name,
        code: branch.code,
        status: branch.status,
      }
    : null;

const departmentSummary = (department) =>
  department
    ? {
        _id: department._id,
        name: department.name,
        active: department.active,
      }
    : null;

const formatScopedRow = (row, organizationById, branchById, departmentById) => ({
  ...row,
  organization: organizationSummary(
    organizationById.get(String(row.organizationId))
  ),
  branch: row.branchId
    ? branchSummary(branchById.get(String(row.branchId)))
    : null,
  ...(row.departmentId !== undefined
    ? {
        department: row.departmentId
          ? departmentSummary(departmentById.get(String(row.departmentId)))
          : null,
      }
    : {}),
});

const attachOrgAndBranchDetails = async (rows) => {
  if (!rows?.length) return rows;

  const organizationIds = [
    ...new Set(rows.map((row) => String(row.organizationId))),
  ];
  const branchIds = [
    ...new Set(
      rows.filter((row) => row.branchId).map((row) => String(row.branchId))
    ),
  ];
  const departmentIds = [
    ...new Set(
      rows
        .filter((row) => row.departmentId)
        .map((row) => String(row.departmentId))
    ),
  ];

  const [organizations, branches, departments] = await Promise.all([
    Organization.find({ _id: { $in: organizationIds } })
      .select("_id name status")
      .lean(),
    branchIds.length
      ? Branch.find({ _id: { $in: branchIds } })
          .select("_id name code status")
          .lean()
      : [],
    departmentIds.length
      ? Department.find({ _id: { $in: departmentIds } })
          .select("_id name active")
          .lean()
      : [],
  ]);

  const organizationById = new Map(
    organizations.map((organization) => [String(organization._id), organization])
  );
  const branchById = new Map(
    branches.map((branch) => [String(branch._id), branch])
  );
  const departmentById = new Map(
    departments.map((department) => [String(department._id), department])
  );

  return rows.map((row) =>
    formatScopedRow(row, organizationById, branchById, departmentById)
  );
};

const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString("hex");

const randomEmployeeCode = async (organizationId) => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = `EMP-${Array.from(crypto.randomBytes(4))
      .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
      .join("")}`;
    const exists = await StaffProfile.exists({ organizationId, employeeCode: code });
    if (!exists) return code;
  }
  throw new AppError("employee_code_generation_failed", 500);
};

const assertOrganizationExists = async (organizationId) => {
  const organization = await Organization.exists({ _id: organizationId });
  if (!organization) throw new AppError("organization_not_found", 404);
};

const assertJobTitleInScope = async ({
  jobTitleId,
  organizationId,
  branchId,
}) => {
  const jobTitle = await JobTitle.findOne({
    _id: jobTitleId,
    organizationId,
    active: true,
  }).lean();

  if (!jobTitle) throw new AppError("job_title_not_found", 404);

  if (jobTitle.branchId && branchId && String(jobTitle.branchId) !== String(branchId)) {
    throw new AppError("job_title_not_in_branch", 400);
  }

  return jobTitle;
};

const assertDepartmentsInScope = async ({
  departmentIds = [],
  organizationId,
  branchId,
}) => {
  if (!departmentIds.length) return [];

  const unique = [...new Set(departmentIds.map(String))];
  const rows = await Department.find({
    _id: { $in: unique },
    organizationId,
  })
    .select("_id active branchId")
    .lean();

  const byId = new Map(rows.map((row) => [String(row._id), row]));
  if (unique.some((id) => !byId.has(id))) {
    throw new AppError("department_not_found", 404);
  }
  if (rows.some((row) => !row.active)) {
    throw new AppError("department_inactive", 400);
  }

  for (const row of rows) {
    if (row.branchId && branchId && String(row.branchId) !== String(branchId)) {
      throw new AppError("department_not_in_branch", 400);
    }
  }

  return unique;
};

const resolveJobTitleDepartmentId = async ({
  departmentId,
  organizationId,
  branchId,
}) => {
  if (departmentId === undefined) return undefined;
  if (!departmentId) return null;

  const [resolved] = await assertDepartmentsInScope({
    departmentIds: [departmentId],
    organizationId,
    branchId: branchId || undefined,
  });
  return resolved;
};

/**
 * Validates job title, departments, and manager for an invite or manual profile.
 * Returns null when no employment fields were sent; otherwise a normalised payload.
 */
const validateEmploymentAssignment = async ({
  organizationId,
  branchId,
  jobTitleId,
  departmentIds,
  reportsToStaffId,
  startDate,
  employeeCode,
  requireJobTitle = true,
}) => {
  const hasExtra =
    (departmentIds && departmentIds.length) ||
    reportsToStaffId ||
    startDate ||
    employeeCode;

  if (!jobTitleId && !hasExtra && requireJobTitle) return null;

  if (!jobTitleId && requireJobTitle) throw new AppError("job_title_required", 400);
  if (!branchId) throw new AppError("branch_required_for_staff", 400);
  if (!startDate && requireJobTitle) throw new AppError("start_date_required", 400);

  await assertBranchInOrganization(branchId, organizationId);
  if (jobTitleId) {
    await assertJobTitleInScope({ jobTitleId, organizationId, branchId });
  }
  const scopedDepartments = await assertDepartmentsInScope({
    departmentIds,
    organizationId,
    branchId,
  });

  if (reportsToStaffId) {
    const manager = await StaffProfile.findOne({
      _id: reportsToStaffId,
      organizationId,
      status: StaffProfileStatus.ACTIVE,
    }).lean();

    if (!manager) throw new AppError("manager_not_found", 404);
    if (String(manager.branchId) !== String(branchId)) {
      throw new AppError("manager_not_in_branch", 400);
    }
  }

  if (employeeCode) {
    const taken = await StaffProfile.exists({ organizationId, employeeCode });
    if (taken) throw new AppError("employee_code_taken", 409);
  }

  return {
    jobTitleId: jobTitleId || null,
    branchId,
    departmentIds: scopedDepartments,
    reportsToStaffId: reportsToStaffId || null,
    startDate: startDate ? new Date(startDate) : new Date(),
    employeeCode: employeeCode || null,
  };
};

/** Creates a profile row; skips quietly when this user already has one in the org. */
const insertStaffProfile = async ({
  userId,
  organizationId,
  branchId,
  jobTitleId,
  departmentIds,
  reportsToStaffId,
  startDate,
  employeeCode,
  contractedWeeklyHours,
  role,
  allowDeviceCheckIn,
  session,
}) => {
  let membershipRole = role;
  if (!membershipRole) {
    const membershipQuery = Membership.findOne({
      userId,
      organizationId,
      status: ActiveInactiveStatus.ACTIVE,
    }).select("role");
    if (session) membershipQuery.session(session);
    const membership = await membershipQuery.lean();
    membershipRole = membership?.role;
  }
  if (!membershipRole) throw new AppError("no_membership_for_scope", 403);
  assertRoleMayHaveStaffProfile(membershipRole);

  const existsQuery = StaffProfile.exists({ userId, organizationId });
  if (session) existsQuery.session(session);
  if (await existsQuery) return null;

  const code = employeeCode || (await randomEmployeeCode(organizationId));

  try {
    const createArgs = [
      {
        userId,
        organizationId,
        branchId,
        employeeCode: code,
        departmentIds: departmentIds || [],
        startDate: startDate || new Date(),
        contractedWeeklyHours:
          contractedWeeklyHours == null ? 37.5 : Number(contractedWeeklyHours),
        qrToken: randomToken(),
        allowDeviceCheckIn: Boolean(allowDeviceCheckIn),
        status: StaffProfileStatus.ACTIVE,
        ...(jobTitleId ? { jobTitleId } : {}),
        ...(reportsToStaffId ? { reportsToStaffId } : {}),
      },
    ];
    const options = session ? { session } : {};
    const [profile] = await StaffProfile.create(createArgs, options);
    const leaveService = require("@adminServices/leave/leaveService");
    await leaveService.seedDefaultAnnualLeave({ profile, session });
    return profile;
  } catch (error) {
    if (duplicateKey(error)) {
      if (error.keyPattern?.employeeCode) {
        throw new AppError("employee_code_taken", 409);
      }
      if (error.keyPattern?.userId) {
        return null;
      }
      if (error.keyPattern?.qrToken) {
        throw new AppError("staff_profile_creation_failed", 500);
      }
      if (error.keyPattern?.nfcTagId) {
        throw new AppError("nfc_tag_taken", 409);
      }
    }
    throw error;
  }
};

// --- Departments ---

const createDepartment = async ({
  actor,
  organizationId,
  name,
  branchId,
  sortOrder,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const scopedBranchId = scopeBranchFilter(standing, branchId);
  assertMayManageStaff(standing, scopedBranchId);
  await assertOrganizationExists(organizationId);
  await assertBranchInOrganization(scopedBranchId, organizationId);

  try {
    const department = await Department.create({
      organizationId,
      branchId: scopedBranchId,
      name,
      sortOrder: sortOrder ?? 0,
    });
    const [withDetails] = await attachOrgAndBranchDetails([
      department.toObject(),
    ]);
    return withDetails;
  } catch (error) {
    if (duplicateKey(error)) throw new AppError("department_name_taken", 409);
    throw error;
  }
};

const parseActiveInactiveFilter = (active, status) => {
  if (active !== undefined && active !== null && String(active) !== "") {
    if (active === true || active === "true" || active === "1") return true;
    if (active === false || active === "false" || active === "0") return false;
  }
  if (status === "active") return true;
  if (status === "inactive") return false;
  return null;
};

const activeInactiveCountFacets = (countMatch) => ({
  ...allCountFacet(countMatch),
  activeCount: [
    { $match: { ...countMatch, active: true } },
    { $count: "count" },
  ],
  inactiveCount: [
    { $match: { ...countMatch, active: false } },
    { $count: "count" },
  ],
});

const activeInactiveCountsFromFacet = (result) => ({
  all: facetCount(result.allCount),
  active: facetCount(result.activeCount),
  inactive: facetCount(result.inactiveCount),
});

const listDepartments = async ({
  organizationId,
  page,
  limit,
  skip,
  keyword,
  branchId,
  active,
  status,
}) => {
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };

  if (branchId !== undefined) {
    match.branchId = branchId
      ? new mongoose.Types.ObjectId(String(branchId))
      : null;
  }

  const or = keywordOr(keyword, ["name"], { trim: true });
  if (or) match.$or = or;

  const countMatch = { ...match };
  const activeFilter = parseActiveInactiveFilter(active, status);
  if (activeFilter !== null) match.active = activeFilter;

  const { data, meta, result } = await paginateWithFacet({
    model: Department,
    match,
    page,
    limit,
    skip,
    sort: { createdAt: -1 },
    extraFacets: activeInactiveCountFacets(countMatch),
  });

  return {
    data: await attachOrgAndBranchDetails(data),
    meta: { ...meta, counts: activeInactiveCountsFromFacet(result) },
  };
};

const getDepartment = async ({ departmentId, organizationId }) => {
  const department = await Department.findOne({
    _id: departmentId,
    organizationId,
  }).lean();

  if (!department) throw new AppError("department_not_found", 404);
  const [withDetails] = await attachOrgAndBranchDetails([department]);
  return withDetails;
};

const updateDepartment = async ({
  actor,
  departmentId,
  organizationId,
  name,
  branchId,
  sortOrder,
  active,
}) => {
  const department = await Department.findOne({ _id: departmentId, organizationId });
  if (!department) throw new AppError("department_not_found", 404);

  const standing = await actorStanding(actor, organizationId);
  assertMayManageStaff(standing, department.branchId);

  if (name !== undefined) department.name = name;
  if (sortOrder !== undefined) department.sortOrder = Number(sortOrder);
  if (active !== undefined) department.active = Boolean(active);
  if (branchId !== undefined) {
    const nextBranchId = branchId
      ? scopeBranchFilter(standing, branchId)
      : null;
    if (nextBranchId) {
      assertMayManageStaff(standing, nextBranchId);
      await assertBranchInOrganization(nextBranchId, organizationId);
    }
    department.branchId = nextBranchId;
  }

  if (!department.isModified()) throw new AppError("nothing_to_update", 400);

  try {
    await department.save();
    const [withDetails] = await attachOrgAndBranchDetails([
      department.toObject(),
    ]);
    return withDetails;
  } catch (error) {
    if (duplicateKey(error)) throw new AppError("department_name_taken", 409);
    throw error;
  }
};

// --- Job titles ---

const assertOwnBranchOnly = (standing, branchId) => {
  if (
    standing.role === MembershipRole.SITE_MANAGER &&
    branchId !== undefined &&
    String(branchId || "") !== String(standing.branchId)
  ) {
    throw new AppError("job_title_outside_managed_branch", 403);
  }
};

const createJobTitle = async ({
  actor,
  organizationId,
  name,
  branchId,
  departmentId,
  level,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const scopedBranchId = scopeBranchFilter(standing, branchId);
  assertOwnBranchOnly(standing, branchId);
  assertMayManageStaff(standing, scopedBranchId);
  await assertOrganizationExists(organizationId);
  await assertBranchInOrganization(scopedBranchId, organizationId);

  if (level && !Object.values(JobTitleLevel).includes(level)) {
    throw new AppError("invalid_job_title_level", 400);
  }

  const nextDepartmentId = await resolveJobTitleDepartmentId({
    departmentId,
    organizationId,
    branchId: scopedBranchId,
  });

  try {
    const jobTitle = await JobTitle.create({
      organizationId,
      branchId: scopedBranchId,
      departmentId: nextDepartmentId ?? null,
      name,
      level: level || JobTitleLevel.STAFF,
    });
    const [withDetails] = await attachOrgAndBranchDetails([jobTitle.toObject()]);
    return withDetails;
  } catch (error) {
    if (duplicateKey(error)) throw new AppError("job_title_name_taken", 409);
    throw error;
  }
};

const listJobTitles = async ({
  actor,
  organizationId,
  page,
  limit,
  skip,
  keyword,
  branchId,
  departmentId,
  active,
  status,
  level,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };

  if (
    standing.role === MembershipRole.SITE_MANAGER ||
    standing.role === MembershipRole.LINE_MANAGER
  ) {
    match.branchId = {
      $in: [
        ...(standing.branchId
          ? [new mongoose.Types.ObjectId(String(standing.branchId))]
          : []),
        null,
      ],
    };
  } else if (branchId !== undefined) {
    match.branchId = branchId
      ? new mongoose.Types.ObjectId(String(branchId))
      : null;
  }

  if (departmentId !== undefined) {
    match.departmentId = departmentId
      ? new mongoose.Types.ObjectId(String(departmentId))
      : null;
  }

  if (level) match.level = level;

  const or = keywordOr(keyword, ["name"], { trim: true });
  if (or) match.$or = or;

  const countMatch = { ...match };
  const activeFilter = parseActiveInactiveFilter(active, status);
  if (activeFilter !== null) match.active = activeFilter;

  const { data, meta, result } = await paginateWithFacet({
    model: JobTitle,
    match,
    page,
    limit,
    skip,
    sort: { name: 1 },
    extraFacets: activeInactiveCountFacets(countMatch),
  });

  return {
    data: await attachOrgAndBranchDetails(data),
    meta: { ...meta, counts: activeInactiveCountsFromFacet(result) },
  };
};

const getJobTitle = async ({ jobTitleId, organizationId }) => {
  const jobTitle = await JobTitle.findOne({
    _id: jobTitleId,
    organizationId,
  }).lean();

  if (!jobTitle) throw new AppError("job_title_not_found", 404);
  const [withDetails] = await attachOrgAndBranchDetails([jobTitle]);
  return withDetails;
};

const updateJobTitle = async ({
  actor,
  jobTitleId,
  organizationId,
  name,
  level,
  branchId,
  departmentId,
  active,
}) => {
  const jobTitle = await JobTitle.findOne({ _id: jobTitleId, organizationId });
  if (!jobTitle) throw new AppError("job_title_not_found", 404);

  const standing = await actorStanding(actor, organizationId);
  assertMayManageStaff(standing, jobTitle.branchId);
  assertOwnBranchOnly(standing, branchId);

  if (name !== undefined) jobTitle.name = name;
  if (level !== undefined) {
    if (!Object.values(JobTitleLevel).includes(level)) {
      throw new AppError("invalid_job_title_level", 400);
    }
    jobTitle.level = level;
  }
  if (active !== undefined) jobTitle.active = Boolean(active);
  if (branchId !== undefined) {
    const nextBranchId = branchId
      ? scopeBranchFilter(standing, branchId)
      : null;
    if (nextBranchId) {
      assertMayManageStaff(standing, nextBranchId);
      await assertBranchInOrganization(nextBranchId, organizationId);
    }
    jobTitle.branchId = nextBranchId;
  }

  if (departmentId !== undefined) {
    jobTitle.departmentId = await resolveJobTitleDepartmentId({
      departmentId,
      organizationId,
      branchId: jobTitle.branchId,
    });
  } else if (jobTitle.departmentId && branchId !== undefined) {
    await resolveJobTitleDepartmentId({
      departmentId: jobTitle.departmentId,
      organizationId,
      branchId: jobTitle.branchId,
    });
  }

  if (!jobTitle.isModified()) throw new AppError("nothing_to_update", 400);

  try {
    await jobTitle.save();
    const [withDetails] = await attachOrgAndBranchDetails([jobTitle.toObject()]);
    return withDetails;
  } catch (error) {
    if (duplicateKey(error)) throw new AppError("job_title_name_taken", 409);
    throw error;
  }
};

// --- Staff profiles ---

const COUNTED_STAFF_ROLES = [
  MembershipRole.STAFF,
  MembershipRole.LINE_MANAGER,
  MembershipRole.SITE_MANAGER,
];

const emptyStaffRoleCounts = () => ({
  all: 0,
  staff: 0,
  lineManager: 0,
  siteManager: 0,
});

const emptyStaffList = (page, limit) => ({
  data: [],
  meta: { ...generateMeta(page, limit, 0), counts: emptyStaffRoleCounts() },
});

const parseStaffListRole = (role) => {
  if (role == null || String(role).trim() === "") return null;
  const value = String(role).trim();
  if (!COUNTED_STAFF_ROLES.includes(value)) {
    throw new AppError("invalid_membership_role", 400);
  }
  return value;
};

const objectId = (value) => new mongoose.Types.ObjectId(String(value));

/** Join one related document. Runs only on the current page. */
const joinOne = (from, localField, as, project) => {
  const lookup = {
    $lookup: { from, localField, foreignField: "_id", as },
  };
  if (project) {
    lookup.$lookup.pipeline = [{ $project: project }, { $limit: 1 }];
  }
  return [
    lookup,
    { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: true } },
  ];
};

/** Linked StaffProfile + user name. Original id field is kept. */
const joinLinkedStaff = (localField, as) => [
  {
    $lookup: {
      from: StaffProfile.collection.name,
      localField,
      foreignField: "_id",
      pipeline: [
        {
          $lookup: {
            from: User.collection.name,
            localField: "userId",
            foreignField: "_id",
            pipeline: [
              {
                $project: {
                  name: 1,
                  email: 1,
                  image: { $ifNull: ["$profileIcon", ""] },
                },
              },
              { $limit: 1 },
            ],
            as: "user",
          },
        },
        {
          $project: {
            employeeCode: 1,
            name: { $ifNull: [{ $arrayElemAt: ["$user.name", 0] }, ""] },
            email: { $ifNull: [{ $arrayElemAt: ["$user.email", 0] }, ""] },
            image: { $ifNull: [{ $arrayElemAt: ["$user.image", 0] }, ""] },
          },
        },
        { $limit: 1 },
      ],
      as,
    },
  },
  { $addFields: { [as]: { $arrayElemAt: [`$${as}`, 0] } } },
];

/**
 * Active staff / lineManager / siteManager membership for this organisation.
 * Profiles with no matching membership are dropped by the following $unwind.
 */
const joinStaffMembership = (organizationId) => ({
  $lookup: {
    from: Membership.collection.name,
    localField: "userId",
    foreignField: "userId",
    pipeline: [
      {
        $match: {
          organizationId,
          status: ActiveInactiveStatus.ACTIVE,
          role: { $in: COUNTED_STAFF_ROLES },
        },
      },
      { $limit: 1 },
    ],
    as: "membership",
  },
});

/**
 * All related collections for a staff row. Used after skip/limit on list
 * and as the body of get-by-id — one pipeline, no extra finds.
 */
const staffLookups = [
  ...joinOne(User.collection.name, "userId", "user", {
    name: 1,
    email: 1,
    image: { $ifNull: ["$profileIcon", ""] },
  }),
  ...joinOne(JobTitle.collection.name, "jobTitleId", "jobTitle", {
    name: 1,
    level: 1,
  }),
  ...joinOne(Branch.collection.name, "branchId", "branch", {
    name: 1,
    code: 1,
    status: 1,
    address: 1,
    timezone: 1,
    assemblyPoint: 1,
  }),
  {
    $lookup: {
      from: Department.collection.name,
      localField: "departmentIds",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, branchId: 1 } }],
      as: "departments",
    },
  },
  ...joinLinkedStaff("supervisorStaffId", "supervisor"),
  ...joinLinkedStaff("reportsToStaffId", "reportsTo"),
  {
    $addFields: {
      role: { $ifNull: ["$membership.role", null] },
      supervisorStaffId: { $ifNull: ["$supervisorStaffId", null] },
      reportsToStaffId: { $ifNull: ["$reportsToStaffId", null] },
      supervisionIntervalMonths: { $ifNull: ["$supervisionIntervalMonths", null] },
      appraisalIntervalMonths: { $ifNull: ["$appraisalIntervalMonths", null] },
      allowDeviceCheckIn: { $eq: ["$allowDeviceCheckIn", true] },
      emergencyContactName: { $ifNull: ["$emergencyContactName", ""] },
      emergencyContactPhone: { $ifNull: ["$emergencyContactPhone", ""] },
    },
  },
  {
    $project: {
      pinHash: 0,
      membership: 0,
    },
  },
];

const countsFromRoleRows = (rows = [], result) =>
  countsFromGroupRows(rows, COUNTED_STAFF_ROLES, result);

const createStaffProfile = async ({
  actor,
  organizationId,
  userId,
  branchId,
  employeeCode,
  jobTitleId,
  departmentIds,
  reportsToStaffId,
  startDate,
  contractedWeeklyHours,
  phone,
  emergencyContactName,
  emergencyContactPhone,
  photoUrl,
  bannerUrl,
  ward,
  locationLabel,
  pin,
  status,
  allowDeviceCheckIn,
}) => {
  if (!userId) throw new AppError("user_id_required", 400);
  if (!branchId) throw new AppError("branch_required_for_staff", 400);

  const standing = await actorStanding(actor, organizationId);
  assertMayManageStaff(standing, branchId);
  await assertOrganizationExists(organizationId);
  await assertBranchInOrganization(branchId, organizationId);

  const user = await User.findById(userId).select("_id").lean();
  if (!user) throw new AppError("user_not", 404);

  const membership = await Membership.findOne({
    userId,
    organizationId,
    status: ActiveInactiveStatus.ACTIVE,
  }).lean();

  if (!membership) throw new AppError("no_membership_for_scope", 403);
  assertRoleMayHaveStaffProfile(membership.role);

  if (
    membership.branchId &&
    String(membership.branchId) !== String(branchId)
  ) {
    throw new AppError("membership_branch_mismatch", 400);
  }

  const existingProfile = await StaffProfile.exists({ userId, organizationId });
  if (existingProfile) throw new AppError("staff_profile_already_exists", 409);

  const requireJobTitle = roleRequiresJobTitle(membership.role);
  const employment = await validateEmploymentAssignment({
    organizationId,
    branchId,
    jobTitleId,
    departmentIds,
    reportsToStaffId,
    startDate,
    employeeCode,
    requireJobTitle,
  });

  if (status && !Object.values(StaffProfileStatus).includes(status)) {
    throw new AppError("invalid_staff_profile_status", 400);
  }

  let pinHash = "";
  if (pin !== undefined && pin !== null && String(pin) !== "") {
    if (!/^\d{4,8}$/.test(String(pin))) {
      throw new AppError("invalid_staff_pin", 400);
    }
    pinHash = await bcrypt.hash(String(pin), 10);
  }

  try {
    const profile = await insertStaffProfile({
      userId,
      organizationId,
      branchId,
      jobTitleId: employment.jobTitleId,
      departmentIds: employment.departmentIds,
      reportsToStaffId: employment.reportsToStaffId,
      startDate: employment.startDate,
      employeeCode: employment.employeeCode,
      contractedWeeklyHours,
      role: membership.role,
      allowDeviceCheckIn: parseAllowDeviceCheckIn(allowDeviceCheckIn, false),
    });

    applyEmergencyContact(profile, {
      emergencyContactName,
      emergencyContactPhone,
    });
    if (pinHash) profile.pinHash = pinHash;
    if (phone) profile.phone = phone;
    if (photoUrl) profile.photoUrl = photoUrl;
    if (bannerUrl) profile.bannerUrl = bannerUrl;
    if (ward) profile.ward = ward;
    if (locationLabel) profile.locationLabel = locationLabel;
    if (status) {
      profile.status = status;
      profile.inactiveAt =
        status === StaffProfileStatus.INACTIVE ? new Date() : null;
    }
    if (profile.isModified()) {
      await profile.save();
    }
    if (pinHash) {
      notifyStaffKioskPin({
        userId,
        organizationId,
        branchId,
        pin,
      });
    }

    return getStaffProfile({
      staffProfileId: profile._id,
      organizationId,
    });
  } catch (error) {
    if (duplicateKey(error)) {
      if (error.keyPattern?.employeeCode) {
        throw new AppError("employee_code_taken", 409);
      }
      if (error.keyPattern?.userId) {
        throw new AppError("staff_profile_already_exists", 409);
      }
      if (error.keyPattern?.qrToken) {
        throw new AppError("staff_profile_creation_failed", 500);
      }
      if (error.keyPattern?.nfcTagId) {
        throw new AppError("nfc_tag_taken", 409);
      }
    }
    throw error;
  }
};

const lineManagerDirectoryMatch = async ({ actor, organizationId, match }) => {
  const manager = await StaffProfile.findOne({
    userId: actor._id,
    organizationId,
  })
    .select("_id branchId")
    .lean();
  if (!manager) return false;

  const reports = await StaffProfile.find({
    organizationId,
    $or: [
      { reportsToStaffId: manager._id },
      { supervisorStaffId: manager._id },
    ],
  })
    .select("_id")
    .lean();

  if (reports.length) {
    match._id = { $in: [manager._id, ...reports.map((row) => row._id)] };
    return true;
  }

  if (manager.branchId) {
    match.branchId = manager.branchId;
    return true;
  }

  match._id = manager._id;
  return true;
};

const buildStaffListMatch = async ({
  organizationId,
  actor,
  branchId,
  departmentId,
  jobTitleId,
  status,
  keyword,
}) => {
  const match = { organizationId: objectId(organizationId) };

  if (actor) {
    const standing = await actorStanding(actor, organizationId);
    if (standing.role === MembershipRole.LINE_MANAGER) {
      const inDirectory = await lineManagerDirectoryMatch({
        actor,
        organizationId,
        match,
      });
      if (!inDirectory) return null;
    } else {
      const scopedBranchId = scopeBranchFilter(standing, branchId);
      if (scopedBranchId) match.branchId = objectId(scopedBranchId);
      else if (branchId) match.branchId = objectId(branchId);

      const inScope = await applyLineManagerStaffScope({
        match,
        standing,
        actor,
        organizationId,
        staffIdField: "_id",
      });
      if (!inScope) return null;
    }
  } else if (branchId) {
    match.branchId = objectId(branchId);
  }

  if (departmentId) match.departmentIds = objectId(departmentId);
  if (jobTitleId) match.jobTitleId = objectId(jobTitleId);
  if (status) match.status = status;

  const trimmed = keyword && String(keyword).trim();
  if (trimmed) {
    const users = await User.find({
      $or: [
        { name: { $regex: trimmed, $options: "i" } },
        { email: { $regex: trimmed, $options: "i" } },
      ],
    })
      .select("_id")
      .lean();

    match.$or = [
      { employeeCode: { $regex: trimmed, $options: "i" } },
      { userId: { $in: users.map((user) => user._id) } },
    ];
  }

  return match;
};

const listStaffProfiles = async ({
  organizationId,
  page,
  limit,
  skip,
  keyword,
  branchId,
  departmentId,
  jobTitleId,
  status,
  role,
  actor,
}) => {
  const listRole = parseStaffListRole(role);
  const match = await buildStaffListMatch({
    organizationId,
    actor,
    branchId,
    departmentId,
    jobTitleId,
    status,
    keyword,
  });
  if (!match) return emptyStaffList(page, limit);

  const roleFilter = listRole ? [{ $match: { "membership.role": listRole } }] : [];

  const pipeline = [
    { $match: match },
    joinStaffMembership(match.organizationId),
    { $unwind: "$membership" },
    {
      $facet: {
        allCount: [{ $count: "count" }],
        counts: [{ $group: { _id: "$membership.role", count: { $sum: 1 } } }],
        totalCount: [...roleFilter, { $count: "count" }],
        data: [
          ...roleFilter,
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          ...staffLookups,
        ],
      },
    },
  ];

  const [result] = await StaffProfile.aggregate(pipeline);

  return {
    data: result?.data || [],
    meta: {
      ...generateMeta(page, limit, facetCount(result?.totalCount)),
      counts: countsFromRoleRows(result?.counts, result),
    },
  };
};

/** Live team list for the caller — direct reports only, never cached. */
const listDirectReports = async ({ actor, organizationId }) => {
  const ids = await resolveSubordinateStaffIds({
    userId: actor._id,
    organizationId,
  });

  if (!ids.length) return [];

  return StaffProfile.aggregate([
    { $match: { _id: { $in: ids }, organizationId: objectId(organizationId) } },
    joinStaffMembership(objectId(organizationId)),
    { $unwind: { path: "$membership", preserveNullAndEmptyArrays: true } },
    ...staffLookups,
  ]);
};

const getStaffProfile = async ({ staffProfileId, organizationId }) => {
  const orgOid = objectId(organizationId);
  const [profile] = await StaffProfile.aggregate([
    {
      $match: {
        _id: objectId(staffProfileId),
        organizationId: orgOid,
      },
    },
    joinStaffMembership(orgOid),
    { $unwind: { path: "$membership", preserveNullAndEmptyArrays: true } },
    ...staffLookups,
  ]);

  if (!profile) throw new AppError("staff_profile_not_found", 404);
  return profile;
};

const updateStaffProfile = async ({
  actor,
  staffProfileId,
  organizationId,
  branchId,
  employeeCode,
  jobTitleId,
  departmentIds,
  reportsToStaffId,
  startDate,
  contractedWeeklyHours,
  phone,
  emergencyContactName,
  emergencyContactPhone,
  photoUrl,
  bannerUrl,
  ward,
  locationLabel,
  pin,
  nfcTagId,
  status,
  supervisorStaffId,
  supervisionIntervalMonths,
  appraisalIntervalMonths,
  allowDeviceCheckIn,
}) => {
  const profile = await StaffProfile.findOne({
    _id: staffProfileId,
    organizationId,
  });

  if (!profile) throw new AppError("staff_profile_not_found", 404);

  const standing = await actorStanding(actor, organizationId);
  assertMayManageStaff(standing, profile.branchId);

  const targetBranchId = branchId ?? profile.branchId;

  if (branchId !== undefined) {
    await assertBranchInOrganization(branchId, organizationId);
    profile.branchId = branchId;
  }

  if (employeeCode !== undefined) {
    const taken = await StaffProfile.exists({
      organizationId,
      employeeCode,
      _id: { $ne: profile._id },
    });
    if (taken) throw new AppError("employee_code_taken", 409);
    profile.employeeCode = employeeCode;
  }

  if (jobTitleId !== undefined) {
    if (jobTitleId) {
      await assertJobTitleInScope({
        jobTitleId,
        organizationId,
        branchId: targetBranchId,
      });
      profile.jobTitleId = jobTitleId;
    } else {
      profile.jobTitleId = null;
    }
  }

  if (departmentIds !== undefined) {
    profile.departmentIds = await assertDepartmentsInScope({
      departmentIds,
      organizationId,
      branchId: targetBranchId,
    });
  }

  if (reportsToStaffId !== undefined) {
    if (!reportsToStaffId) {
      profile.reportsToStaffId = null;
    } else {
      if (String(reportsToStaffId) === String(profile._id)) {
        throw new AppError("cannot_report_to_self", 400);
      }
      const manager = await StaffProfile.findOne({
        _id: reportsToStaffId,
        organizationId,
        status: StaffProfileStatus.ACTIVE,
      }).lean();
      if (!manager) throw new AppError("manager_not_found", 404);
      if (String(manager.branchId) !== String(targetBranchId)) {
        throw new AppError("manager_not_in_branch", 400);
      }
      profile.reportsToStaffId = reportsToStaffId;
    }
  }

  if (startDate !== undefined) profile.startDate = new Date(startDate);
  if (contractedWeeklyHours !== undefined) {
    profile.contractedWeeklyHours = Number(contractedWeeklyHours);
  }
  if (phone !== undefined) profile.phone = phone;
  applyEmergencyContact(profile, {
    emergencyContactName,
    emergencyContactPhone,
  });
  if (photoUrl !== undefined) profile.photoUrl = photoUrl;
  if (bannerUrl !== undefined) profile.bannerUrl = bannerUrl;
  if (ward !== undefined) profile.ward = ward;
  if (locationLabel !== undefined) profile.locationLabel = locationLabel;
  if (allowDeviceCheckIn !== undefined) {
    profile.allowDeviceCheckIn = parseAllowDeviceCheckIn(
      allowDeviceCheckIn,
      false
    );
  }

  if (nfcTagId !== undefined) {
    const trimmed = nfcTagId == null ? "" : String(nfcTagId).trim();
    profile.nfcTagId = trimmed || undefined;
  }

  if (pin !== undefined) {
    if (!pin) {
      profile.pinHash = "";
    } else {
      if (!/^\d{4,8}$/.test(String(pin))) {
        throw new AppError("invalid_staff_pin", 400);
      }
      profile.pinHash = await bcrypt.hash(String(pin), 10);
    }
  }

  if (status !== undefined) {
    if (!Object.values(StaffProfileStatus).includes(status)) {
      throw new AppError("invalid_staff_profile_status", 400);
    }
    if (status !== profile.status) {
      profile.status = status;
      profile.inactiveAt =
        status === StaffProfileStatus.INACTIVE ? new Date() : null;
    }
  }

  if (
    hasComplianceFields({
      supervisorStaffId,
      supervisionIntervalMonths,
      appraisalIntervalMonths,
    })
  ) {
    await applyComplianceFields(profile, {
      organizationId,
      supervisorStaffId,
      supervisionIntervalMonths,
      appraisalIntervalMonths,
    });
  }

  if (!profile.isModified()) throw new AppError("nothing_to_update", 400);

  try {
    await profile.save();
    if (pin) {
      notifyStaffKioskPin({
        userId: profile.userId,
        organizationId,
        branchId: profile.branchId,
        pin,
      });
    }
    return getStaffProfile({ staffProfileId: profile._id, organizationId });
  } catch (error) {
    if (duplicateKey(error)) {
      if (error.keyPattern?.employeeCode) {
        throw new AppError("employee_code_taken", 409);
      }
      if (error.keyPattern?.nfcTagId) {
        throw new AppError("nfc_tag_taken", 409);
      }
    }
    throw error;
  }
};

module.exports = {
  createDepartment,
  listDepartments,
  getDepartment,
  updateDepartment,
  createJobTitle,
  listJobTitles,
  getJobTitle,
  updateJobTitle,
  validateEmploymentAssignment,
  insertStaffProfile,
  createStaffProfile,
  listStaffProfiles,
  listDirectReports,
  getStaffProfile,
  updateStaffProfile,
};
