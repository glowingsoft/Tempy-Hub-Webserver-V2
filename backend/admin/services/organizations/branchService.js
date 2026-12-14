const crypto = require("crypto");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const { Branch } = require("@models/Branch");
const { receptionChanges, carerCallPhoneOf } = require("./branchReception");
const { Organization } = require("@models/Organization");
const { BranchActivationCode } = require("@models/BranchActivationCode");
const { User } = require("@models/UserModel");
const { Membership } = require("@models/Membership");
const { StaffProfile } = require("@models/StaffProfile");
const { StaffInvitation } = require("@models/StaffInvitation");
const { sendTransactionalEmail } = require("@utils/mailer");
const {
  siteEmergencyPinEmailTemplate,
  siteActivationCodeEmailTemplate,
} = require("@utils/emailTemplates");
const {
  paginateWithFacet,
  keywordOr,
  facetCount,
  statusTabCountFacets,
  statusTabCountsFromFacet,
} = require("@utils/paginate");
const { nameKeyOf } = require("@utils/nameKey");
const { AppError } = require("@services/_errors/AppError");
const {
  BranchStatus,
  ActivationCodeStatus,
  MembershipRole,
  ActiveInactiveStatus,
  StaffInvitationStatus,
} = require("@models/domainEnums");

/** `randomInt` rather than `randomBytes % 10`, which biases towards 0–5. */
const randomDigits = (length) =>
  Array.from({ length }, () => crypto.randomInt(0, 10)).join("");

const BRANCH_CODE_LENGTH = 6;
const BRANCH_CODE_PATTERN = /^[A-Z0-9]{6}$/;

const normalizeBranchCode = (value) => String(value ?? "").trim().toUpperCase();

const assertValidBranchCode = (code) => {
  if (
    code.length !== BRANCH_CODE_LENGTH ||
    !BRANCH_CODE_PATTERN.test(code) ||
    !/[A-Z]/.test(code) ||
    !/[0-9]/.test(code)
  ) {
    throw new AppError("invalid_branch_code", 400);
  }
};

const assertBranchCodeFree = async (code, excludeId) => {
  const filter = { code };
  if (excludeId) filter._id = { $ne: excludeId };
  if (await Branch.exists(filter)) throw new AppError("branch_code_taken", 409);
};

const duplicateBranchKeyError = (error) => {
  if (error?.code !== 11000) return null;
  const key = Object.keys(error.keyPattern || {})[0];
  if (key === "code") return new AppError("branch_code_taken", 409);
  return new AppError("branch_name_taken", 409);
};

const resolveBranchCode = async (requested, excludeId) => {
  const code = normalizeBranchCode(requested);
  if (!code) throw new AppError("branch_code_required", 400);
  assertValidBranchCode(code);
  await assertBranchCodeFree(code, excludeId);
  return code;
};

const DEFAULT_MAX_SHIFT_HOURS = 12;
const DEFAULT_EARLY_CLOCK_IN_MINUTES = 60;

const NUMBER_SETTING_FIELDS = new Set([
  "lateGraceMinutes",
  "autoClockOutHoursAfterShiftEnd",
  "autoClockOutHoursAfterClockIn",
  "visitorAutoCheckoutHoursAfterVisitUntil",
  "visitorAutoCheckoutHoursAfterCheckIn",
  "maxShiftHours",
  "earlyClockInMinutes",
]);

const BRANCH_MANAGER_ROLES = [
  MembershipRole.SITE_MANAGER,
  MembershipRole.LINE_MANAGER,
];

const toObjectId = (value) => {
  try {
    return new mongoose.Types.ObjectId(String(value));
  } catch {
    throw new AppError("branch_not_found", 404);
  }
};

const SETTING_FIELDS = [
  "enableBreaks",
  "lateGraceMinutes",
  "allowPhoneCheckIn",
  "paidBreaks",
  "enableLeaveRequests",
  "autoClockOutHoursAfterShiftEnd",
  "autoClockOutHoursAfterClockIn",
  "visitorAutoCheckoutHoursAfterVisitUntil",
  "visitorAutoCheckoutHoursAfterCheckIn",
  "maxShiftHours",
  "earlyClockInMinutes",
];

const normalizeHoursSetting = (value, fallback) => {
  if (value === undefined || value === null || value === "") return fallback;
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 0) {
    throw new AppError("invalid_auto_clock_out_hours", 400);
  }
  return hours;
};

const normalizeEarlyClockInMinutes = (value) => {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_EARLY_CLOCK_IN_MINUTES;
  }
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new AppError("invalid_early_clock_in_minutes", 400);
  }
  return minutes;
};

const normalizeMaxShiftHours = (value) => {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_MAX_SHIFT_HOURS;
  }
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 1) {
    throw new AppError("invalid_max_shift_hours", 400);
  }
  return hours;
};

const normalizeBreakBands = (bands) => {
  if (!Array.isArray(bands)) {
    throw new AppError("invalid_break_bands", 400);
  }
  return bands.map((band) => {
    const minShiftHours = Number(band?.minShiftHours);
    const fromMinutes =
      band?.unpaidBreakMinutes !== undefined
        ? Number(band.unpaidBreakMinutes) / 60
        : undefined;
    const unpaidBreakHours = Number(
      fromMinutes !== undefined ? fromMinutes : band?.unpaidBreakHours
    );
    if (
      !Number.isFinite(minShiftHours) ||
      !Number.isFinite(unpaidBreakHours) ||
      minShiftHours < 0 ||
      unpaidBreakHours < 0
    ) {
      throw new AppError("invalid_break_bands", 400);
    }
    return { minShiftHours, unpaidBreakHours };
  });
};

const buildSettings = (settings) => ({
  enableBreaks: Boolean(settings?.enableBreaks),
  lateGraceMinutes:
    settings?.lateGraceMinutes === undefined
      ? 5
      : Number(settings.lateGraceMinutes),
  allowPhoneCheckIn: Boolean(settings?.allowPhoneCheckIn),
  paidBreaks: Boolean(settings?.paidBreaks),
  enableLeaveRequests:
    settings?.enableLeaveRequests === undefined
      ? true
      : Boolean(settings.enableLeaveRequests),
  autoClockOutHoursAfterShiftEnd: normalizeHoursSetting(
    settings?.autoClockOutHoursAfterShiftEnd,
    3
  ),
  autoClockOutHoursAfterClockIn: normalizeHoursSetting(
    settings?.autoClockOutHoursAfterClockIn,
    10
  ),
  visitorAutoCheckoutHoursAfterVisitUntil: normalizeHoursSetting(
    settings?.visitorAutoCheckoutHoursAfterVisitUntil,
    1
  ),
  visitorAutoCheckoutHoursAfterCheckIn: normalizeHoursSetting(
    settings?.visitorAutoCheckoutHoursAfterCheckIn,
    10
  ),
  maxShiftHours: normalizeMaxShiftHours(settings?.maxShiftHours),
  earlyClockInMinutes: normalizeEarlyClockInMinutes(settings?.earlyClockInMinutes),
  ...(settings?.breakBands !== undefined
    ? { breakBands: normalizeBreakBands(settings.breakBands) }
    : {}),
});

const requireSiteManagerInvite = (siteManager) => {
  if (!siteManager || typeof siteManager !== "object" || Array.isArray(siteManager)) {
    throw new AppError("site_manager_required", 400);
  }
  const email = String(siteManager.email || "").trim().toLowerCase();
  if (!email) throw new AppError("site_manager_email_required", 400);
  return {
    email,
    name: String(siteManager.name || "").trim(),
  };
};

const inviteSiteManagerForBranch = async ({
  actor,
  organizationId,
  branchId,
  siteManager,
}) => {
  const { email, name } = requireSiteManagerInvite(siteManager);
  if (!actor) throw new AppError("auth_token_missing", 401);
  const membershipService = require("./membershipService");
  return membershipService.inviteMember({
    actor,
    organizationId,
    email,
    name,
    role: MembershipRole.SITE_MANAGER,
    branchId,
    isBranchManager: true,
  });
};

const loadSiteManagerRecipient = async ({ organizationId, branchId }) => {
  const [branch, organization] = await Promise.all([
    Branch.findOne({ _id: branchId, organizationId })
      .select("name managerUserId")
      .lean(),
    Organization.findById(organizationId).select("name").lean(),
  ]);
  if (!branch) return null;

  const context = {
    branchName: branch.name || "",
    organizationName: organization?.name || "",
  };

  let userId = branch.managerUserId;
  if (!userId) {
    const membership = await Membership.findOne({
      organizationId,
      branchId,
      role: MembershipRole.SITE_MANAGER,
      status: ActiveInactiveStatus.ACTIVE,
    })
      .select("userId")
      .lean();
    userId = membership?.userId;
  }

  if (userId) {
    const user = await User.findById(userId).select("name email").lean();
    if (user?.email) {
      return { email: user.email, name: user.name || "", ...context };
    }
  }

  const invitation = await StaffInvitation.findOne({
    organizationId,
    branchId,
    role: MembershipRole.SITE_MANAGER,
    status: StaffInvitationStatus.PENDING,
  })
    .select("email name")
    .sort({ createdAt: -1 })
    .lean();
  if (invitation?.email) {
    return {
      email: invitation.email,
      name: invitation.name || "",
      ...context,
    };
  }

  return null;
};

const notifySiteManager = async ({ organizationId, branchId, build }) => {
  try {
    const recipient = await loadSiteManagerRecipient({
      organizationId,
      branchId,
    });
    if (!recipient?.email) return;
    const { subject, html, previewUrl } = build(recipient);
    await sendTransactionalEmail({
      to: recipient.email,
      subject,
      html,
      previewUrl,
    });
  } catch (error) {
    console.error("site_manager_notify_failed", error);
  }
};

const applyManager = async ({ actor, organizationId, branchId, manager }) => {
  if (manager.userId) {
    await assignExistingBranchManager({
      organizationId,
      branchId,
      userId: manager.userId,
    });
    return { managerUserId: manager.userId, managerInvitation: null };
  }

  if (manager.email) {
    if (!actor) throw new AppError("auth_token_missing", 401);
    const membershipService = require("./membershipService");
    const managerInvitation = await membershipService.inviteMember({
      actor,
      organizationId,
      email: manager.email,
      name: manager.name,
      role: MembershipRole.SITE_MANAGER,
      branchId,
      permissions: manager.permissions,
      jobTitleId: manager.jobTitleId,
      departmentIds: manager.departmentIds,
      reportsToStaffId: manager.reportsToStaffId,
      startDate: manager.startDate,
      employeeCode: manager.employeeCode,
      isBranchManager: true,
    });
    return { managerUserId: null, managerInvitation };
  }

  throw new AppError("branch_manager_user_or_email_required", 400);
};

/**
 * Names are unique per organization, not globally — two care groups may each
 * have a "Main entrance". The index enforces it; this only buys a readable error.
 */
const assertBranchNameFree = async (organizationId, name, excludeId) => {
  const filter = { organizationId, nameKey: nameKeyOf(name) };
  if (excludeId) filter._id = { $ne: excludeId };
  if (await Branch.exists(filter)) {
    throw new AppError("branch_name_taken", 409);
  }
};

/**
 * Soft-revokes Site Manager scope on one branch for a user (membership → inactive).
 * Does not touch other branches or org-wide roles.
 */
const revokeBranchSiteManagerScope = async ({
  organizationId,
  branchId,
  userId,
}) => {
  if (!userId) return;

  await Membership.updateOne(
    {
      userId,
      organizationId,
      branchId,
      role: MembershipRole.SITE_MANAGER,
      status: ActiveInactiveStatus.ACTIVE,
    },
    {
      $set: {
        status: ActiveInactiveStatus.INACTIVE,
        deactivatedAt: new Date(),
      },
    }
  );
};

/**
 * Ensures only `keepUserId` (if any) remains an active Site Manager on this branch.
 * Clears leftover scope when managers were reassigned without revocation.
 */
const revokeOtherBranchSiteManagers = async ({
  organizationId,
  branchId,
  keepUserId = null,
}) => {
  const filter = {
    organizationId,
    branchId,
    role: MembershipRole.SITE_MANAGER,
    status: ActiveInactiveStatus.ACTIVE,
  };
  if (keepUserId) filter.userId = { $ne: keepUserId };

  await Membership.updateMany(filter, {
    $set: {
      status: ActiveInactiveStatus.INACTIVE,
      deactivatedAt: new Date(),
    },
  });
};

/**
 * Makes someone the site manager for a branch and records them on the branch row.
 * Revokes any other active Site Manager memberships on this branch first.
 */
const assignExistingBranchManager = async ({
  organizationId,
  branchId,
  userId,
}) => {
  const user = await User.findById(userId).select("_id").lean();
  if (!user) throw new AppError("user_not", 404);

  await revokeOtherBranchSiteManagers({
    organizationId,
    branchId,
    keepUserId: userId,
  });

  await StaffInvitation.updateMany(
    {
      organizationId,
      branchId,
      role: MembershipRole.SITE_MANAGER,
      status: StaffInvitationStatus.PENDING,
    },
    {
      $set: {
        status: StaffInvitationStatus.REVOKED,
        revokedAt: new Date(),
      },
    }
  );

  const existing = await Membership.findOne({
    userId,
    organizationId,
  });

  if (existing?.status === ActiveInactiveStatus.ACTIVE) {
    if (existing.role === MembershipRole.OWNER) {
      throw new AppError("owner_cannot_be_branch_manager", 400);
    }
    existing.role = MembershipRole.SITE_MANAGER;
    existing.branchId = branchId;
    existing.status = ActiveInactiveStatus.ACTIVE;
    await existing.save({ validateModifiedOnly: true });
  } else if (existing) {
    if (existing.role === MembershipRole.OWNER && !existing.branchId) {
      throw new AppError("owner_cannot_be_branch_manager", 400);
    }
    existing.role = MembershipRole.SITE_MANAGER;
    existing.branchId = branchId;
    existing.status = ActiveInactiveStatus.ACTIVE;
    await existing.save({ validateModifiedOnly: true });
  } else {
    try {
      await Membership.create({
        userId,
        organizationId,
        branchId,
        role: MembershipRole.SITE_MANAGER,
        status: ActiveInactiveStatus.ACTIVE,
      });
    } catch (error) {
      if (error.code === 11000) {
        throw new AppError(
          error.keyPattern?.branchId
            ? "site_already_has_manager"
            : "membership_already_exists",
          409
        );
      }
      throw error;
    }
  }

  await Branch.updateOne(
    { _id: branchId, organizationId },
    { $set: { managerUserId: userId } }
  );
  await StaffProfile.updateOne(
    { userId, organizationId, branchId: { $ne: branchId } },
    { $set: { branchId } }
  );
};

const createBranch = async ({
  actor,
  organizationId,
  name,
  code: requestedCode,
  address,
  timezone,
  assemblyPoint,
  carerCallPhone,
  settings,
  siteManager,
  manager,
}) => {
  const organization = await Organization.exists({ _id: organizationId });
  if (!organization) throw new AppError("organization_not_found", 404);

  const managerPayload = siteManager || manager;
  requireSiteManagerInvite(managerPayload);

  await assertBranchNameFree(organizationId, name);
  const code = await resolveBranchCode(requestedCode);

  const payload = {
    organizationId,
    name,
    code,
    address: address ?? null,
    timezone: timezone || "Europe/London",
    assemblyPoint: assemblyPoint || "",
    carerCallPhone:
      carerCallPhone === undefined ? "" : carerCallPhoneOf(carerCallPhone),
    settings: buildSettings(settings),
    status: BranchStatus.ACTIVE,
    activatedAt: new Date(),
  };

  let branch;
  try {
    branch = await Branch.create(payload);
  } catch (error) {
    const duplicate = duplicateBranchKeyError(error);
    if (duplicate) throw duplicate;
    throw error;
  }

  try {
    const managerInvitation = await inviteSiteManagerForBranch({
      actor,
      organizationId,
      branchId: branch._id,
      siteManager: managerPayload,
    });
    return { ...branch.toObject(), managerInvitation };
  } catch (error) {
    await Branch.deleteOne({ _id: branch._id });
    throw error;
  }
};

const BRANCH_STATUSES = Object.values(BranchStatus);

const branchStatusCountFacets = (countMatch) =>
  statusTabCountFacets(countMatch, BRANCH_STATUSES);

const branchStatusCountsFromFacet = (result) =>
  statusTabCountsFromFacet(result, BRANCH_STATUSES);

/** Latest activation code for each branch on this page. Hash stays in the database. */
const activationCodeLookup = (organizationId) => [
  {
    $lookup: {
      from: BranchActivationCode.collection.name,
      let: { branchId: "$_id" },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ["$branchId", "$$branchId"] },
            organizationId,
          },
        },
        { $sort: { createdAt: -1 } },
        { $limit: 1 },
        { $project: { codeHash: 0 } },
      ],
      as: "activationCode",
    },
  },
  {
    $set: {
      activationCode: {
        $ifNull: [{ $arrayElemAt: ["$activationCode", 0] }, null],
      },
    },
  },
];

const listBranches = async ({
  organizationId,
  page,
  limit,
  skip,
  keyword,
  status,
}) => {
  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };

  const or = keywordOr(keyword, ["name", "code"], { trim: true });
  if (or) match.$or = or;

  const countMatch = { ...match };
  if (status) {
    if (!Object.values(BranchStatus).includes(status)) {
      throw new AppError("invalid_branch_status", 400);
    }
    match.status = status;
  }

  const { data, meta, result } = await paginateWithFacet({
    model: Branch,
    match,
    page,
    limit,
    skip,
    extraFacets: branchStatusCountFacets(countMatch),
    extraDataStages: activationCodeLookup(match.organizationId),
  });

  return {
    data,
    meta: { ...meta, counts: branchStatusCountsFromFacet(result) },
  };
};

/**
 * Active site + line managers for one branch. Constants in `$match` (not
 * `$expr`) so Mongo can use `{ branchId, role }` / `organizationId` indexes.
 */
const branchManagersLookup = (organizationId, branchId) => ({
  $lookup: {
    from: Membership.collection.name,
    let: { designatedUserId: "$managerUserId" },
    pipeline: [
      {
        $match: {
          organizationId,
          branchId,
          status: ActiveInactiveStatus.ACTIVE,
          role: { $in: BRANCH_MANAGER_ROLES },
        },
      },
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
                phoneNumber: 1,
                image: { $ifNull: ["$profileIcon", ""] },
              },
            },
            { $limit: 1 },
          ],
          as: "user",
        },
      },
      {
        $lookup: {
          from: StaffProfile.collection.name,
          localField: "userId",
          foreignField: "userId",
          pipeline: [
            { $match: { organizationId } },
            {
              $project: {
                employeeCode: 1,
                photoUrl: 1,
              },
            },
            { $limit: 1 },
          ],
          as: "staffProfile",
        },
      },
      {
        $project: {
          _id: 0,
          membershipId: "$_id",
          userId: 1,
          role: 1,
          name: { $ifNull: [{ $arrayElemAt: ["$user.name", 0] }, ""] },
          email: { $ifNull: [{ $arrayElemAt: ["$user.email", 0] }, ""] },
          phoneNumber: {
            $ifNull: [{ $arrayElemAt: ["$user.phoneNumber", 0] }, ""],
          },
          image: {
            $let: {
              vars: {
                staffPhoto: {
                  $ifNull: [
                    { $arrayElemAt: ["$staffProfile.photoUrl", 0] },
                    "",
                  ],
                },
                userImage: {
                  $ifNull: [{ $arrayElemAt: ["$user.image", 0] }, ""],
                },
              },
              in: {
                $cond: [
                  { $gt: [{ $strLenCP: "$$staffPhoto" }, 0] },
                  "$$staffPhoto",
                  "$$userImage",
                ],
              },
            },
          },
          employeeCode: {
            $ifNull: [{ $arrayElemAt: ["$staffProfile.employeeCode", 0] }, null],
          },
          isDesignatedSiteManager: {
            $eq: ["$userId", "$$designatedUserId"],
          },
          roleRank: {
            $cond: [{ $eq: ["$role", MembershipRole.SITE_MANAGER] }, 0, 1],
          },
        },
      },
      { $sort: { roleRank: 1, name: 1 } },
      { $project: { roleRank: 0 } },
    ],
    as: "managers",
  },
});

/**
 * Branch routes carry no organization in the path, so every lookup is pinned to
 * the caller's resolved scope — otherwise an org id header would be enough to
 * read another tenant's branch.
 */
const getBranch = async ({ branchId, organizationId }) => {
  const orgOid = toObjectId(organizationId);
  const branchOid = toObjectId(branchId);

  const [branch] = await Branch.aggregate([
    { $match: { _id: branchOid, organizationId: orgOid } },
    { $limit: 1 },
    branchManagersLookup(orgOid, branchOid),
    {
      $lookup: {
        from: Organization.collection.name,
        localField: "organizationId",
        foreignField: "_id",
        pipeline: [{ $project: { _id: 0, name: 1 } }],
        as: "organization",
      },
    },
    {
      $set: {
        organizationName: {
          $ifNull: [{ $arrayElemAt: ["$organization.name", 0] }, ""],
        },
      },
    },
    { $unset: "organization" },
  ]);

  if (!branch) throw new AppError("branch_not_found", 404);
  return {
    ...branch,
    carerCallPhone: branch.carerCallPhone || "",
    settings: buildSettings(branch.settings),
  };
};

const updateBranch = async ({
  actor,
  branchId,
  organizationId,
  name,
  code: requestedCode,
  address,
  timezone,
  assemblyPoint,
  reception,
  carerCallPhone,
  settings,
  emergencyPin,
  status,
  managerUserId,
  manager,
}) => {
  const update = {};
  if (reception !== undefined)
    Object.assign(update, receptionChanges(reception));
  if (name !== undefined) {
    await assertBranchNameFree(organizationId, name, branchId);
    update.name = name;
    update.nameKey = nameKeyOf(name);
  }
  if (requestedCode !== undefined) {
    update.code = await resolveBranchCode(requestedCode, branchId);
  }
  if (address !== undefined) update.address = address;
  if (timezone !== undefined) update.timezone = timezone;
  if (assemblyPoint !== undefined) update.assemblyPoint = assemblyPoint;
  if (carerCallPhone !== undefined) {
    update.carerCallPhone = carerCallPhoneOf(carerCallPhone);
  }

  if (settings) {
    for (const field of SETTING_FIELDS) {
      if (settings[field] === undefined) continue;
      update[`settings.${field}`] = NUMBER_SETTING_FIELDS.has(field)
        ? field === "maxShiftHours"
          ? normalizeMaxShiftHours(settings[field])
          : field === "earlyClockInMinutes"
            ? normalizeEarlyClockInMinutes(settings[field])
            : normalizeHoursSetting(settings[field], 0)
        : Boolean(settings[field]);
    }

    if (settings.breakBands !== undefined) {
      update["settings.breakBands"] = normalizeBreakBands(settings.breakBands);
    }
  }

  if (emergencyPin !== undefined) {
    if (!/^\d{6}$/.test(String(emergencyPin))) {
      throw new AppError("invalid_emergency_pin", 400);
    }
    update.emergencyPinHash = await bcrypt.hash(String(emergencyPin), 10);
  }

  if (status !== undefined) {
    if (!Object.values(BranchStatus).includes(status)) {
      throw new AppError("invalid_branch_status", 400);
    }
    update.status = status;
    if (status === BranchStatus.ACTIVE) update.activatedAt = new Date();
  }

  const clearingManager = manager === null || managerUserId === null;
  if (clearingManager) {
    await revokeOtherBranchSiteManagers({
      organizationId,
      branchId,
      keepUserId: null,
    });
    update.managerUserId = null;
  } else if (managerUserId) {
    await assignExistingBranchManager({
      organizationId,
      branchId,
      userId: managerUserId,
    });
  }

  const hasManagerInvite = Boolean(manager && !clearingManager);
  if (
    !Object.keys(update).length &&
    managerUserId === undefined &&
    manager === undefined
  ) {
    throw new AppError("nothing_to_update", 400);
  }

  if (Object.keys(update).length) {
    let updated;
    try {
      updated = await Branch.findOneAndUpdate(
        { _id: branchId, organizationId },
        { $set: update },
        { new: true, runValidators: true }
      ).lean();
    } catch (error) {
      const duplicate = duplicateBranchKeyError(error);
      if (duplicate) throw duplicate;
      throw error;
    }
    if (!updated) throw new AppError("branch_not_found", 404);
  }

  let invitation = null;
  if (hasManagerInvite) {
    const applied = await applyManager({
      actor,
      organizationId,
      branchId,
      manager,
    });
    invitation = applied.managerInvitation;
  }

  const branch = await getBranch({ branchId, organizationId });

  if (emergencyPin !== undefined) {
    await notifySiteManager({
      organizationId,
      branchId,
      build: (recipient) => ({
        subject: `Emergency PIN updated for ${recipient.branchName}`,
        html: siteEmergencyPinEmailTemplate({
          managerName: recipient.name,
          organizationName: recipient.organizationName,
          branchName: recipient.branchName,
          pin: String(emergencyPin),
        }),
        previewUrl: String(emergencyPin),
      }),
    });
  }

  return invitation ? { ...branch, managerInvitation: invitation } : branch;
};

const ACTIVATION_CODE_LENGTH = 4;
const MAX_FAILED_ATTEMPTS = 5;
/**
 * Short by design. A 4-digit code is only 10,000 combinations, so its lifetime
 * and attempt budget carry the security rather than its length.
 */
const DEFAULT_CODE_TTL_HOURS = 12;

/**
 * The plaintext code is returned exactly once; only its hash is stored, so a
 * lost code has to be reissued rather than recovered.
 *
 * Issuing supersedes any code still live for the branch, so at most one of the
 * 10,000 possible codes is guessable at a time.
 */
const issueActivationCode = async ({
  branchId,
  organizationId,
  issuedByUserId,
  issuedToUserId,
  expiresInHours,
  kioskId = null,
}) => {
  const branch = await Branch.findOne({ _id: branchId, organizationId })
    .select("organizationId")
    .lean();
  if (!branch) throw new AppError("branch_not_found", 404);

  const code = randomDigits(ACTIVATION_CODE_LENGTH);
  const ttlHours = Number(expiresInHours) > 0
    ? Number(expiresInHours)
    : DEFAULT_CODE_TTL_HOURS;

  const revokeFilter = { branchId, status: ActivationCodeStatus.ACTIVE };
  if (kioskId) revokeFilter.kioskId = kioskId;
  else {
    revokeFilter.$or = [{ kioskId: null }, { kioskId: { $exists: false } }];
  }

  await BranchActivationCode.updateMany(revokeFilter, {
    $set: { status: ActivationCodeStatus.REVOKED },
  });

  const payload = {
    branchId,
    organizationId: branch.organizationId,
    codeHash: await bcrypt.hash(code, 10),
    issuedByUserId,
    issuedToUserId: issuedToUserId || undefined,
    expiresAt: new Date(Date.now() + ttlHours * 60 * 60 * 1000),
    status: ActivationCodeStatus.ACTIVE,
  };
  if (kioskId) payload.kioskId = kioskId;

  const record = await BranchActivationCode.create(payload);

  await notifySiteManager({
    organizationId,
    branchId,
    build: (recipient) => ({
      subject: `Kiosk activation code for ${recipient.branchName}`,
      html: siteActivationCodeEmailTemplate({
        managerName: recipient.name,
        organizationName: recipient.organizationName,
        branchName: recipient.branchName,
        code,
        ttlHours,
      }),
      previewUrl: code,
    }),
  });

  const { codeHash, ...safe } = record.toObject();
  return { ...safe, code };
};

const listActivationCodes = async ({
  branchId,
  organizationId,
  page,
  limit,
  skip,
  status,
}) => {
  const match = {
    branchId: new mongoose.Types.ObjectId(String(branchId)),
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };
  if (status) match.status = status;

  return paginateWithFacet({
    model: BranchActivationCode,
    match,
    page,
    limit,
    skip,
    extraDataStages: [{ $project: { codeHash: 0 } }],
  });
};

const revokeActivationCode = async ({
  branchId,
  organizationId,
  activationCodeId,
}) => {
  const record = await BranchActivationCode.findOne({
    _id: activationCodeId,
    branchId,
    organizationId,
  });

  if (!record) throw new AppError("activation_code_not_found", 404);
  if (record.status !== ActivationCodeStatus.ACTIVE) {
    throw new AppError("activation_code_not_active", 400);
  }

  record.status = ActivationCodeStatus.REVOKED;
  await record.save();

  const { codeHash, ...safe } = record.toObject();
  return safe;
};

const toSafeActivationCode = (record) => {
  const { codeHash, ...safe } = record.toObject();
  return safe;
};

const persistActivationCodes = (records) =>
  Promise.all(records.map((row) => row.save()));

/**
 * Match a presented code against live hashes for the branch.
 * `consume: true` marks USED (register). Preview leaves status ACTIVE.
 * Failed guesses increment `failedAttempts` and lock at MAX_FAILED_ATTEMPTS.
 */
const matchActivationCode = async ({ branchId, code, consume }) => {
  if (!/^\d{4}$/.test(String(code ?? ""))) {
    throw new AppError("activation_code_invalid", 400);
  }

  const records = await BranchActivationCode.find({
    branchId,
    status: {
      $in: [ActivationCodeStatus.ACTIVE, ActivationCodeStatus.LOCKED],
    },
  }).select("+codeHash");

  if (!records.length) throw new AppError("activation_code_not_found", 404);

  const live = [];
  const now = Date.now();
  const expired = [];
  for (const record of records) {
    if (record.status === ActivationCodeStatus.LOCKED) continue;
    if (record.expiresAt && record.expiresAt.getTime() < now) {
      record.status = ActivationCodeStatus.EXPIRED;
      expired.push(record);
      continue;
    }
    live.push(record);
  }
  if (expired.length) await persistActivationCodes(expired);

  if (!live.length) {
    const anyLocked = records.some(
      (row) => row.status === ActivationCodeStatus.LOCKED
    );
    if (anyLocked) throw new AppError("activation_code_locked", 400);
    throw new AppError("activation_code_expired", 400);
  }

  for (const record of live) {
    if (!(await bcrypt.compare(String(code), record.codeHash))) continue;
    if (consume) {
      record.status = ActivationCodeStatus.USED;
      record.usedAt = new Date();
      await record.save();
    }
    return toSafeActivationCode(record);
  }

  for (const record of live) {
    record.failedAttempts = (record.failedAttempts || 0) + 1;
    if (record.failedAttempts >= MAX_FAILED_ATTEMPTS) {
      record.status = ActivationCodeStatus.LOCKED;
      record.lockedAt = new Date();
    }
  }
  await persistActivationCodes(live);

  if (live.every((row) => row.status === ActivationCodeStatus.LOCKED)) {
    throw new AppError("activation_code_locked", 400);
  }
  throw new AppError("activation_code_invalid", 400);
};

const assertActivationCode = ({ branchId, code }) =>
  matchActivationCode({ branchId, code, consume: false });

const verifyActivationCode = ({ branchId, code }) =>
  matchActivationCode({ branchId, code, consume: true });

module.exports = {
  createBranch,
  listBranches,
  getBranch,
  updateBranch,
  assignExistingBranchManager,
  revokeOtherBranchSiteManagers,
  revokeBranchSiteManagerScope,
  issueActivationCode,
  listActivationCodes,
  revokeActivationCode,
  assertActivationCode,
  verifyActivationCode,
};
