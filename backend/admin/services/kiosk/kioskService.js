const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const moment = require("moment-timezone");
const { paginateWithFacet, keywordOr, facetCount } = require("@utils/paginate");
const {
  actorStanding,
  assertMayManageStaff,
  assertMayConfigureOwnSite,
  assertBranchInOrganization,
  scopeBranchFilter,
} = require("@adminServices/staff/staffAccess");
const { generateMeta } = require("@utils/responseUtil");
const { Kiosk } = require("@models/Kiosk");
const { recordKioskActivity } = require("./kioskActivityService");
const { KioskPairingSession } = require("@models/KioskPairingSession");
const { BranchActivationCode } = require("@models/BranchActivationCode");
const { Branch } = require("@models/Branch");
const { Organization } = require("@models/Organization");
const { StaffProfile } = require("@models/StaffProfile");
const { User } = require("@models/UserModel");
const { JobTitle } = require("@models/JobTitle");
const { Department } = require("@models/Department");
const { VisitSession } = require("@models/VisitSession");
const { ExternalPerson } = require("@models/ExternalPerson");
const { Invitation } = require("@models/Invitation");
const { EvacuationEvent } = require("@models/EvacuationEvent");
const { AppError } = require("@services/_errors/AppError");
const { signKioskToken } = require("@middlewares/kioskMiddleware");
const {
  assertActivationCode,
  verifyActivationCode,
  issueActivationCode,
} = require("@adminServices/organizations/branchService");
const attendanceService = require("@adminServices/attendance/attendanceService");
const visitorInvitationService = require("@adminServices/visitors/visitorInvitationService");
const visitSessionService = require("@adminServices/visitors/visitSessionService");
const { getActiveShiftForStaff } = require("@adminServices/rota/shiftService");
const communicationService = require("@commonServices/communication/communicationService");
const { kioskCheckInOtpEmailTemplate } = require("@utils/emailTemplates");
const { emitKioskPairingReady } = require("@config/sockets/kiosk/kioskSocketEmitter");
const {
  BranchStatus,
  OrganizationStatus,
  KioskSetupStatus,
  KioskMode,
  KioskDeviceType,
  KioskPairingStatus,
  ModuleSlug,
  StaffProfileStatus,
  CheckInMethod,
  VisitSessionStatus,
  EvacuationStatus,
  ExternalPersonType,
  BadgeType,
  KioskActivityType,
  InvitationStatus,
} = require("@models/domainEnums");

const MIN_SEARCH_LENGTH = 2;
const SCAN_TOKEN_TTL_MINUTES = 2;
const SCAN_TOKEN_TTL_MS = SCAN_TOKEN_TTL_MINUTES * 60 * 1000;
const PAIRING_SESSION_TTL_MS = 3 * 60 * 1000;
const KIOSK_OTP_CLOCK_IN_MS = 5 * 60 * 1000;

const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const publicAddress = (address) => {
  if (!address || typeof address !== "object") return null;
  const pick = (key) => {
    const value = address[key];
    return value == null ? "" : String(value);
  };
  const summary = {
    line1: pick("line1"),
    line2: pick("line2"),
    city: pick("city"),
    postcode: pick("postcode"),
    county: pick("county"),
  };
  return Object.values(summary).some((part) => part.trim() !== "")
    ? summary
    : null;
};

const isModuleEnabled = (organization, moduleSlug) => {
  const entry = (organization.moduleAccess || []).find(
    (m) => m.moduleSlug === moduleSlug
  );
  return (
    entry &&
    entry.enabled &&
    (!entry.expiresAt || new Date(entry.expiresAt) > new Date())
  );
};

/**
 * Public branch lookup for kiosk setup. Keyword matches org name, branch
 * name, code, or address. Only sites with sign-in attendance enabled.
 */
const searchBranchesForKiosk = async ({
  keyword,
  page,
  limit,
  skip,
  deviceId,
}) => {
  const term = String(keyword ?? "").trim();
  if (term.length < MIN_SEARCH_LENGTH) {
    throw new AppError("kiosk_branch_search_term_too_short", 400);
  }

  const regex = { $regex: escapeRegex(term), $options: "i" };
  const thisDeviceId = deviceId ? String(deviceId).trim() : "";
  const now = new Date();

  const [result] = await Branch.aggregate([
    { $match: { status: BranchStatus.ACTIVE } },
    {
      $lookup: {
        from: Organization.collection.name,
        localField: "organizationId",
        foreignField: "_id",
        as: "_org",
      },
    },
    { $unwind: "$_org" },
    {
      $match: {
        "_org.status": OrganizationStatus.ACTIVE,
        "_org.moduleAccess": {
          $elemMatch: {
            moduleSlug: ModuleSlug.SIGN_IN_ATTENDANCE,
            enabled: true,
            $or: [
              { expiresAt: { $exists: false } },
              { expiresAt: null },
              { expiresAt: { $gt: now } },
            ],
          },
        },
        $or: [
          { name: regex },
          { code: regex },
          { "address.line1": regex },
          { "address.line2": regex },
          { "address.city": regex },
          { "address.postcode": regex },
          { "address.county": regex },
          { "_org.name": regex },
        ],
      },
    },
    {
      $lookup: {
        from: Kiosk.collection.name,
        let: { siteId: "$_id" },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ["$branchId", "$$siteId"] },
              setupStatus: KioskSetupStatus.REGISTERED,
              deviceId: thisDeviceId
                ? thisDeviceId
                : { $exists: true, $nin: ["", null] },
            },
          },
          { $project: { deviceId: 1, receptionIdentifier: 1, fireEvacuation: 1 } },
          { $limit: 1 },
        ],
        as: "_registeredKiosk",
      },
    },
    {
      $lookup: {
        from: EvacuationEvent.collection.name,
        let: { siteId: "$_id" },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ["$branchId", "$$siteId"] },
              status: EvacuationStatus.ACTIVE,
            },
          },
          { $project: { _id: 1 } },
          { $limit: 1 },
        ],
        as: "_activeEvacuation",
      },
    },
    {
      $facet: {
        data: [
          { $sort: { name: 1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              branchId: "$_id",
              branchName: "$name",
              branchCode: "$code",
              organizationId: 1,
              organizationName: "$_org.name",
              address: 1,
              timezone: 1,
              isRegistered: { $gt: [{ $size: "$_registeredKiosk" }, 0] },
              deviceId: {
                $ifNull: [
                  { $arrayElemAt: ["$_registeredKiosk.deviceId", 0] },
                  null,
                ],
              },
              receptionIdentifier: {
                $ifNull: [
                  {
                    $arrayElemAt: ["$_registeredKiosk.receptionIdentifier", 0],
                  },
                  null,
                ],
              },
              fireEvacuation: {
                $ne: [
                  {
                    $ifNull: [
                      {
                        $arrayElemAt: ["$_registeredKiosk.fireEvacuation", 0],
                      },
                      true,
                    ],
                  },
                  false,
                ],
              },
              evacuationActive: {
                $gt: [{ $size: "$_activeEvacuation" }, 0],
              },
            },
          },
        ],
        totalCount: [{ $count: "count" }],
      },
    },
  ]);

  return {
    data: (result?.data || []).map((row) => ({
      ...row,
      address: publicAddress(row.address),
      isRegistered: Boolean(row.isRegistered),
      deviceId: row.deviceId || null,
      receptionIdentifier: row.receptionIdentifier || null,
      fireEvacuation: row.fireEvacuation !== false,
      evacuationActive: Boolean(row.evacuationActive),
    })),
    meta: generateMeta(page, limit, facetCount(result?.totalCount)),
  };
};

const shapeStaffPreview = async (profile) => {
  const [user, jobTitle, departments, active, cannotClockIn] = await Promise.all([
    User.findById(profile.userId).select("name email phoneNumber").lean(),
    JobTitle.findById(profile.jobTitleId).select("name level").lean(),
    Department.find({ _id: { $in: profile.departmentIds || [] } })
      .select("name")
      .lean(),
    getActiveShiftForStaff({
      staffProfile: profile,
      organizationId: profile.organizationId,
    }),
    attendanceService.staffCannotClockIn(profile._id),
  ]);

  const shift = active.shift
    ? {
        _id: active.shift._id,
        startsAt: active.shift.startsAt,
        endsAt: active.shift.endsAt,
        status: active.shift.status,
        branchId: active.shift.branchId,
      }
    : null;

  return {
    staffId: profile._id,
    employeeCode: profile.employeeCode,
    name: user?.name || "",
    email: user?.email || "",
    photoUrl: profile.photoUrl || "",
    jobTitle: jobTitle?.name || "",
    departments: departments.map((d) => d.name),
    branchId: profile.branchId,
    hasPin: Boolean(profile.pinHash),
    hasNfc: Boolean(profile.nfcTagId),
    shift,
    clockInEligible: !cannotClockIn,
    graceMinutes: active.graceMinutes ?? null,
  };
};

const assertStaffAtKioskBranch = async ({
  staffId,
  organizationId,
  branchId,
}) => {
  const profile = await StaffProfile.findOne({
    _id: staffId,
    organizationId,
    branchId,
    status: StaffProfileStatus.ACTIVE,
  })
    .select("+pinHash")
    .lean();

  if (!profile) throw new AppError("staff_not_at_kiosk_branch", 403);
  return profile;
};

const searchStaffForKiosk = async ({
  organizationId,
  branchId,
  keyword,
  page,
  limit,
  skip,
}) => {
  const term = String(keyword ?? "").trim();
  if (term.length < MIN_SEARCH_LENGTH) {
    throw new AppError("kiosk_staff_search_term_too_short", 400);
  }

  const users = await User.find({
    $or: [
      { name: { $regex: escapeRegex(term), $options: "i" } },
      { email: { $regex: escapeRegex(term), $options: "i" } },
    ],
  })
    .select("_id")
    .lean();

  const match = {
    organizationId,
    branchId,
    status: StaffProfileStatus.ACTIVE,
    $or: [
      { employeeCode: { $regex: escapeRegex(term), $options: "i" } },
      { userId: { $in: users.map((u) => u._id) } },
    ],
  };

  const { data, meta } = await paginateWithFacet({
    model: StaffProfile,
    match,
    page,
    limit,
    skip,
    sort: { employeeCode: 1 },
    extraDataStages: [
      {
        $lookup: {
          from: "users",
          localField: "userId",
          foreignField: "_id",
          as: "user",
        },
      },
      { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "jobtitles",
          localField: "jobTitleId",
          foreignField: "_id",
          as: "jobTitle",
        },
      },
      { $unwind: { path: "$jobTitle", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 1,
          employeeCode: 1,
          photoUrl: 1,
          name: "$user.name",
          jobTitle: "$jobTitle.name",
        },
      },
    ],
  });

  const mapped = data.map((row) => ({
    staffId: row._id,
    employeeCode: row.employeeCode,
    name: row.name || "",
    photoUrl: row.photoUrl || "",
    jobTitle: row.jobTitle || "",
  }));

  return { data: mapped, meta };
};

const getStaffPreviewForKiosk = async ({
  organizationId,
  branchId,
  staffId,
}) => {
  const profile = await assertStaffAtKioskBranch({
    staffId,
    organizationId,
    branchId,
  });
  return shapeStaffPreview(profile);
};

const resolvePhoneForStaff = (profile, user) => {
  const phone = (profile.phone || user?.phoneNumber || "").trim();
  if (!phone) throw new AppError("staff_phone_not_found", 400);
  return phone;
};

const requestKioskCheckInOtp = async ({
  organizationId,
  branchId,
  staffId,
}) => {
  if (!staffId) throw new AppError("staff_id_required", 400);

  const profile = await assertStaffAtKioskBranch({
    staffId,
    organizationId,
    branchId,
  });

  const user = await User.findById(profile.userId).select(
    "email otpInfo timezone accountState"
  );

  if (!user) throw new AppError("user_not", 404);
  if (["restricted", "suspended"].includes(user.accountState?.status)) {
    throw new AppError("your_account_4", 403);
  }

  const email = String(user.email || "").trim().toLowerCase();
  if (!email) throw new AppError("staff_email_not_found", 400);

  const otp = user.generateOtp("email", user.timezone || "UTC");
  if (otp?.error === "too_many_otp_requests") {
    throw new AppError("too_many_otp_requests", 400);
  }

  await user.save();
  communicationService
    .sendEmailAws({
      emails: [email],
      subject: "Kiosk Check-in OTP",
      body: kioskCheckInOtpEmailTemplate(otp),
    })
    .catch(() => {});

  return {
    staffId: profile._id,
    otp,
    email,
    expiresInMinutes: 10,
  };
};

const verifyKioskCheckInOtp = async ({
  organizationId,
  branchId,
  staffId,
  otp,
}) => {
  const profile = await assertStaffAtKioskBranch({
    staffId,
    organizationId,
    branchId,
  });

  const user = await User.findById(profile.userId).select(
    "otpInfo timezone email"
  );
  if (!user) throw new AppError("user_not", 404);

  const userOtp = user.otpInfo?.emailOtp;
  if (!userOtp?.otp || userOtp.otp !== String(otp)) {
    throw new AppError("invalid_otp", 400);
  }

  const currentTime = moment.tz(Date.now(), user.timezone || "UTC").valueOf();
  if (userOtp.otpExpires && userOtp.otpExpires < currentTime) {
    throw new AppError("otp_has", 400);
  }

  const clockInExpiresAt = new Date(Date.now() + KIOSK_OTP_CLOCK_IN_MS);
  userOtp.otp = "";
  userOtp.otpExpires = "";
  userOtp.otpUsed = true;
  userOtp.kioskVerifiedUntil = clockInExpiresAt;
  await user.save();

  const [staff, branch, organization, session] = await Promise.all([
    shapeStaffPreview(profile),
    Branch.findById(branchId)
      .select("name code timezone status address organizationId")
      .lean(),
    publicOrganization(organizationId),
    attendanceService.getOpenClockInSessionForStaff({ staffProfile: profile }),
  ]);

  return {
    verified: true,
    clockedIn: Boolean(session),
    clockInExpiresAt,
    staff,
    branch: branch
      ? {
          _id: branch._id,
          name: branch.name,
          code: branch.code,
          timezone: branch.timezone,
          status: branch.status,
          address: publicAddress(branch.address),
        }
      : null,
    organization,
    session: session || null,
  };
};

const randomScanToken = () => crypto.randomBytes(24).toString("hex");

const getKioskQr = async ({ kiosk, organizationId }) => {
  if (!kiosk?._id) throw new AppError("kiosk_not_found", 404);

  const now = Date.now();
  const stillValid =
    kiosk.scanToken &&
    kiosk.scanTokenExpiresAt &&
    new Date(kiosk.scanTokenExpiresAt).getTime() > now;

  let scanToken = kiosk.scanToken;
  let scanTokenExpiresAt = kiosk.scanTokenExpiresAt;

  if (!stillValid) {
    scanToken = randomScanToken();
    scanTokenExpiresAt = new Date(now + SCAN_TOKEN_TTL_MS);
    await Kiosk.updateOne(
      { _id: kiosk._id },
      { $set: { scanToken, scanTokenExpiresAt } }
    );
  }

  const remainingMs = Math.max(
    0,
    new Date(scanTokenExpiresAt).getTime() - now
  );

  return {
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    organizationId,
    scanToken,
    expiresAt: scanTokenExpiresAt,
    expiresInMinutes: SCAN_TOKEN_TTL_MINUTES,
    remainingMinutes: Math.max(0, Math.ceil(remainingMs / 60000)),
    qrPayload: `tempyhub://kiosk?token=${scanToken}`,
  };
};

const expireStalePairingSessions = async (kioskId) => {
  await KioskPairingSession.updateMany(
    {
      kioskId,
      status: KioskPairingStatus.PENDING_CONFIRMATION,
      expiresAt: { $lte: new Date() },
    },
    { $set: { status: KioskPairingStatus.EXPIRED } }
  );
};

const loadKioskByScanToken = async (scanToken) => {
  const kiosk = await Kiosk.findOne({
    scanToken: String(scanToken || "").trim(),
    scanTokenExpiresAt: { $gt: new Date() },
    setupStatus: KioskSetupStatus.REGISTERED,
  }).lean();
  if (!kiosk) throw new AppError("kiosk_scan_token_invalid", 400);
  if (kiosk.kioskMode === KioskMode.LOCKED) throw new AppError("kiosk_locked", 403);
  return kiosk;
};

const replacePendingPairing = async (kioskId) => {
  await expireStalePairingSessions(kioskId);
  await KioskPairingSession.updateMany(
    {
      kioskId,
      status: KioskPairingStatus.PENDING_CONFIRMATION,
    },
    { $set: { status: KioskPairingStatus.CANCELLED } }
  );
};

const scanKioskFromPhone = async ({
  scanToken,
  userId,
  organizationId,
}) => {
  const kiosk = await Kiosk.findOne({
    scanToken: String(scanToken).trim(),
    scanTokenExpiresAt: { $gt: new Date() },
    setupStatus: KioskSetupStatus.REGISTERED,
  }).lean();

  if (!kiosk) throw new AppError("kiosk_scan_token_invalid", 400);

  const branch = await Branch.findById(kiosk.branchId)
    .select("organizationId status")
    .lean();
  if (!branch || branch.status !== BranchStatus.ACTIVE) {
    throw new AppError("branch_not_active", 403);
  }

  await assertAttendanceModule(branch.organizationId);

  if (String(branch.organizationId) !== String(organizationId)) {
    throw new AppError("no_membership_for_scope", 403);
  }

  const profile = await StaffProfile.findOne({
    userId,
    organizationId,
    branchId: kiosk.branchId,
    status: StaffProfileStatus.ACTIVE,
  })
    .select("+pinHash")
    .lean();

  if (!profile) throw new AppError("staff_not_at_kiosk_branch", 403);

  await expireStalePairingSessions(kiosk._id);

  await KioskPairingSession.updateMany(
    {
      kioskId: kiosk._id,
      status: KioskPairingStatus.PENDING_CONFIRMATION,
    },
    { $set: { status: KioskPairingStatus.CANCELLED } }
  );

  const session = await KioskPairingSession.create({
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    organizationId: branch.organizationId,
    staffId: profile._id,
    scanToken: kiosk.scanToken,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
    expiresAt: new Date(Date.now() + PAIRING_SESSION_TTL_MS),
  });

  const preview = await shapeStaffPreview(profile);
  emitKioskPairingReady({ kioskId: kiosk._id, session });

  return {
    sessionId: session._id,
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    staff: preview,
  };
};

const scanContractorFromPhone = async ({ scanToken, userId }) => {
  const kiosk = await Kiosk.findOne({
    scanToken: String(scanToken || "").trim(),
    scanTokenExpiresAt: { $gt: new Date() },
    setupStatus: KioskSetupStatus.REGISTERED,
  }).lean();

  if (!kiosk) throw new AppError("kiosk_scan_token_invalid", 400);
  if (kiosk.kioskMode === KioskMode.LOCKED) throw new AppError("kiosk_locked", 403);

  const branch = await Branch.findById(kiosk.branchId)
    .select("organizationId status")
    .lean();
  if (!branch || branch.status !== BranchStatus.ACTIVE) {
    throw new AppError("branch_not_active", 403);
  }

  const person = await ExternalPerson.findOne({
    userId,
    branchId: kiosk.branchId,
    type: ExternalPersonType.CONTRACTOR,
  }).lean();
  if (!person) throw new AppError("contractor_not_at_kiosk_branch", 403);

  const email = String(person.email || "").trim().toLowerCase();
  const invitation = email
    ? await Invitation.findOne({
        branchId: kiosk.branchId,
        visitorEmail: email,
        badgeType: BadgeType.CONTRACTOR,
        status: { $in: visitorInvitationService.OPEN_INVITE_STATUSES },
        visitingUntil: { $gte: new Date() },
      })
        .sort({ arrivalAt: 1 })
        .lean()
    : null;
  if (!invitation) throw new AppError("contractor_invitation_required", 403);

  await visitSessionService.assertNoOpenVisit({
    branchId: kiosk.branchId,
    externalPersonId: person._id,
    person,
  });

  await expireStalePairingSessions(kiosk._id);
  await KioskPairingSession.updateMany(
    {
      kioskId: kiosk._id,
      status: KioskPairingStatus.PENDING_CONFIRMATION,
    },
    { $set: { status: KioskPairingStatus.CANCELLED } }
  );

  const session = await KioskPairingSession.create({
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    organizationId: branch.organizationId,
    externalPersonId: person._id,
    invitationId: invitation._id,
    scanToken: kiosk.scanToken,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
    expiresAt: new Date(Date.now() + PAIRING_SESSION_TTL_MS),
  });

  emitKioskPairingReady({ kioskId: kiosk._id, session });

  return {
    sessionId: session._id,
    kind: "contractor",
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    expiresAt: session.expiresAt,
    contractor: {
      externalPersonId: person._id,
      name: person.name,
      photoUrl: person.photoUrl || "",
    },
    invitationId: invitation._id,
  };
};

const scanFamilyFromPhone = async ({
  scanToken,
  visit,
  invitationId,
  visitorName,
}) => {
  const kiosk = await loadKioskByScanToken(scanToken);
  if (String(kiosk.branchId) !== String(visit.branchId)) {
    throw new AppError("visit_wrong_kiosk", 403);
  }

  const branch = await Branch.findById(kiosk.branchId)
    .select("organizationId status")
    .lean();
  if (!branch || branch.status !== BranchStatus.ACTIVE) {
    throw new AppError("branch_not_active", 403);
  }
  if (String(branch.organizationId) !== String(visit.organizationId)) {
    throw new AppError("visit_wrong_kiosk", 403);
  }

  const invitation = await Invitation.findOne({
    _id: invitationId,
    branchId: kiosk.branchId,
  }).lean();
  if (!invitation) throw new AppError("visit_pass_unavailable", 409);
  if (invitation.status === InvitationStatus.CHECKED_IN)
    throw new AppError("visit_already_checked_in", 409);
  if (!visitorInvitationService.OPEN_INVITE_STATUSES.includes(invitation.status))
    throw new AppError("visit_pass_unavailable", 409);
  if (invitation.visitingUntil && invitation.visitingUntil.getTime() < Date.now()) {
    throw new AppError("invitation_expired", 400);
  }

  await replacePendingPairing(kiosk._id);

  const session = await KioskPairingSession.create({
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    organizationId: branch.organizationId,
    familyVisitId: visit._id,
    invitationId: invitation._id,
    scanToken: kiosk.scanToken,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
    expiresAt: new Date(Date.now() + PAIRING_SESSION_TTL_MS),
  });

  emitKioskPairingReady({ kioskId: kiosk._id, session });

  return {
    sessionId: session._id,
    kind: "family",
    kioskId: kiosk._id,
    branchId: kiosk.branchId,
    expiresAt: session.expiresAt,
    visitId: visit._id,
    visitorName: visitorName || invitation.visitorName || "",
  };
};

const getPendingPairing = async ({ kioskId }) => {
  await expireStalePairingSessions(kioskId);

  const session = await KioskPairingSession.findOne({
    kioskId,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
    expiresAt: { $gt: new Date() },
  })
    .sort({ createdAt: -1 })
    .lean();

  if (!session) return { session: null, staff: null, contractor: null, family: null };

  const pending = {
    sessionId: session._id,
    status: session.status,
    expiresAt: session.expiresAt,
    kind: session.familyVisitId
      ? "family"
      : session.externalPersonId
        ? "contractor"
        : "staff",
  };

  if (session.familyVisitId) {
    const invitation = await Invitation.findById(session.invitationId)
      .select(
        "visitorName visitorEmail arrivalAt visitingUntil instructions status residentId"
      )
      .lean();
    if (!invitation) return { session: null, staff: null, contractor: null, family: null };
    return {
      session: pending,
      staff: null,
      contractor: null,
      family: {
        visitId: session.familyVisitId,
        invitationId: invitation._id,
        visitorName: invitation.visitorName,
        visitorEmail: invitation.visitorEmail || "",
        arrivalAt: invitation.arrivalAt,
        visitingUntil: invitation.visitingUntil,
        instructions: invitation.instructions || "",
        status: invitation.status,
        residentId: invitation.residentId || null,
      },
    };
  }

  if (session.externalPersonId) {
    const [person, invitation] = await Promise.all([
      ExternalPerson.findById(session.externalPersonId)
        .select("name photoUrl email phone type branchId")
        .lean(),
      Invitation.findById(session.invitationId)
        .select(
          "visitorName visitorEmail badgeType arrivalAt visitingUntil hostStaffId instructions status branchId"
        )
        .lean(),
    ]);
    if (!person) return { session: null, staff: null, contractor: null, family: null };

    let hostName = "";
    if (invitation?.hostStaffId) {
      const host = await StaffProfile.findById(invitation.hostStaffId)
        .select("userId")
        .lean();
      if (host?.userId) {
        const hostUser = await User.findById(host.userId).select("name").lean();
        hostName = hostUser?.name || "";
      }
    }

    return {
      session: pending,
      staff: null,
      family: null,
      contractor: {
        externalPersonId: person._id,
        name: person.name,
        email: person.email || "",
        phone: person.phone || "",
        photoUrl: person.photoUrl || "",
        type: person.type,
        branchId: person.branchId,
        invitation: invitation
          ? {
              invitationId: invitation._id,
              visitorName: invitation.visitorName,
              visitorEmail: invitation.visitorEmail,
              badgeType: invitation.badgeType,
              status: invitation.status,
              arrivalAt: invitation.arrivalAt,
              visitingUntil: invitation.visitingUntil,
              instructions: invitation.instructions || "",
              hostStaffId: invitation.hostStaffId || null,
              hostName,
              branchId: invitation.branchId,
            }
          : null,
      },
    };
  }

  const profile = await StaffProfile.findById(session.staffId)
    .select("+pinHash")
    .lean();
  if (!profile) return { session: null, staff: null, contractor: null, family: null };

  const staff = await shapeStaffPreview(profile);
  return {
    session: pending,
    staff,
    contractor: null,
    family: null,
  };
};

const confirmPairingAndClockIn = async ({
  kioskId,
  organizationId,
  branchId,
  sessionId,
  clientEventId,
  occurredAt,
  image,
}) => {
  const session = await KioskPairingSession.findOne({
    _id: sessionId,
    kioskId,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
    expiresAt: { $gt: new Date() },
  }).lean();

  if (!session) throw new AppError("kiosk_pairing_not_found", 404);

  if (session.familyVisitId) {
    const kioskVisitService = require("@adminServices/kiosk/kioskVisitService");
    const visit = await kioskVisitService.confirmFamilyQrCheckIn({
      organizationId,
      branchId,
      kioskId,
      invitationId: session.invitationId,
      photoUrl: image,
    });
    await KioskPairingSession.updateOne(
      { _id: session._id },
      {
        $set: {
          status: KioskPairingStatus.CONFIRMED,
          confirmedAt: new Date(),
        },
      }
    );
    touchLastCheckIn(kioskId);
    recordKioskActivity({
      kioskId,
      branchId,
      type: KioskActivityType.CHECK_IN,
      name: visit?.person?.name,
      externalPersonId: visit?.person?._id,
    });
    return { kind: "family", visit };
  }

  if (session.externalPersonId) {
    const kioskVisitService = require("@adminServices/kiosk/kioskVisitService");
    const visit = await kioskVisitService.confirmContractorQrCheckIn({
      organizationId,
      branchId,
      kioskId,
      externalPersonId: session.externalPersonId,
      invitationId: session.invitationId,
      photoUrl: image,
    });
    await KioskPairingSession.updateOne(
      { _id: session._id },
      {
        $set: {
          status: KioskPairingStatus.CONFIRMED,
          confirmedAt: new Date(),
        },
      }
    );
    touchLastCheckIn(kioskId);
    recordKioskActivity({
      kioskId,
      branchId,
      type: KioskActivityType.CHECK_IN,
      externalPersonId: session.externalPersonId,
    });
    return { kind: "contractor", visit };
  }

  const profile = await assertStaffAtKioskBranch({
    staffId: session.staffId,
    organizationId,
    branchId,
  });

  const attendance = await attendanceService.clockInForStaff({
    staffProfile: profile,
    organizationId,
    branchId,
    checkInMethod: CheckInMethod.QR,
    clientEventId,
    occurredAt,
    image,
  });

  await KioskPairingSession.updateOne(
    { _id: session._id },
    {
      $set: {
        status: KioskPairingStatus.CONFIRMED,
        confirmedAt: new Date(),
      },
    }
  );

  touchLastCheckIn(kioskId);
  recordKioskActivity({ kioskId, branchId, type: KioskActivityType.CHECK_IN, userId: profile.userId });
  return attendance;
};

const cancelPairing = async ({ kioskId, sessionId }) => {
  const session = await KioskPairingSession.findOne({
    _id: sessionId,
    kioskId,
    status: KioskPairingStatus.PENDING_CONFIRMATION,
  });

  if (!session) throw new AppError("kiosk_pairing_not_found", 404);

  session.status = KioskPairingStatus.CANCELLED;
  await session.save();
  return { sessionId: session._id, status: session.status };
};

const assertAttendanceModule = async (organizationId) => {
  const organization = await Organization.findById(organizationId)
    .select("moduleAccess status")
    .lean();

  if (!organization) throw new AppError("organization_not_found", 404);
  if (organization.status !== OrganizationStatus.ACTIVE) {
    throw new AppError("organization_suspended", 403);
  }
  if (!isModuleEnabled(organization, ModuleSlug.SIGN_IN_ATTENDANCE)) {
    throw new AppError("module_not_enabled", 403, { module: ModuleSlug.SIGN_IN_ATTENDANCE });
  }

  return organization;
};

const fireEvacuationEnabled = (kiosk) => kiosk?.fireEvacuation !== false;

const parseOptionalBoolean = (value, errorKey) => {
  if (value === undefined) return undefined;
  if (value === true || value === "true" || value === 1 || value === "1") {
    return true;
  }
  if (value === false || value === "false" || value === 0 || value === "0") {
    return false;
  }
  throw new AppError(errorKey, 400);
};

const deviceKioskFlags = async (kiosk) => ({
  fireEvacuation: fireEvacuationEnabled(kiosk),
  evacuationActive: Boolean(
    await EvacuationEvent.exists({
      branchId: kiosk.branchId,
      status: EvacuationStatus.ACTIVE,
    })
  ),
});

const publicOrganization = async (organizationId) => {
  if (!organizationId) return null;
  const org = await Organization.findById(organizationId)
    .select("name status")
    .lean();
  if (!org) return null;
  return { _id: org._id, name: org.name || "", status: org.status };
};

const organizationForKiosk = async (kiosk, branch) => {
  let organizationId = branch?.organizationId;
  if (!organizationId && kiosk?.branchId) {
    const row = await Branch.findById(kiosk.branchId)
      .select("organizationId")
      .lean();
    organizationId = row?.organizationId;
  }
  return publicOrganization(organizationId);
};

const sanitizeKiosk = (kiosk) => ({
  _id: kiosk._id,
  branchId: kiosk.branchId,
  deviceId: kiosk.deviceId || null,
  receptionIdentifier: kiosk.receptionIdentifier || "",
  fireEvacuation: fireEvacuationEnabled(kiosk),
  locationLabel: kiosk.locationLabel || "",
  deviceType: kiosk.deviceType || null,
  nfcTagId: kiosk.nfcTagId || null,
  setupStatus: kiosk.setupStatus,
  kioskMode: kiosk.kioskMode,
  lastHeartbeatAt: kiosk.lastHeartbeatAt,
  lastCheckInAt: kiosk.lastCheckInAt,
  createdAt: kiosk.createdAt,
  updatedAt: kiosk.updatedAt,
});

const kioskAuthPayload = async (kiosk) => {
  const row = kiosk.toObject ? kiosk.toObject() : kiosk;
  const shaped = sanitizeKiosk(row);
  const [flags, organization] = await Promise.all([
    deviceKioskFlags(row),
    organizationForKiosk(row),
  ]);
  return {
    token: signKioskToken(row),
    kiosk: shaped,
    organization,
    receptionIdentifier: shaped.receptionIdentifier || null,
    ...flags,
  };
};

const resolveStaffForKiosk = async ({
  organizationId,
  branchId,
  staffId,
  nfcTagId,
  employeeCode,
  pin,
}) => {
  const baseQuery = {
    organizationId,
    status: StaffProfileStatus.ACTIVE,
  };

  let profile;
  let checkInMethod = CheckInMethod.KIOSK;

  if (nfcTagId) {
    profile = await StaffProfile.findOne({
      ...baseQuery,
      nfcTagId: String(nfcTagId).trim(),
    }).lean();
    checkInMethod = CheckInMethod.NFC;
  } else if (employeeCode && pin !== undefined && pin !== null && String(pin) !== "") {
    profile = await StaffProfile.findOne({
      ...baseQuery,
      employeeCode: String(employeeCode).trim(),
    }).lean();

    if (!profile) throw new AppError("staff_identification_failed", 400);
    if (
      !profile.pinHash ||
      !(await bcrypt.compare(String(pin), profile.pinHash))
    ) {
      throw new AppError("staff_pin_incorrect", 400);
    }
  } else if (
    staffId &&
    pin !== undefined &&
    pin !== null &&
    String(pin) !== ""
  ) {
    profile = await StaffProfile.findOne({
      ...baseQuery,
      _id: staffId,
    }).lean();

    if (!profile) throw new AppError("staff_identification_failed", 400);
    if (
      !profile.pinHash ||
      !(await bcrypt.compare(String(pin), profile.pinHash))
    ) {
      throw new AppError("staff_pin_incorrect", 400);
    }
    checkInMethod = CheckInMethod.KIOSK;
  } else if (staffId) {
    profile = await StaffProfile.findOne({
      ...baseQuery,
      _id: staffId,
    }).lean();
    if (!profile) throw new AppError("staff_identification_failed", 400);

    const owner = await User.findById(profile.userId)
      .select("otpInfo.emailOtp.kioskVerifiedUntil")
      .lean();
    const verifiedUntil = owner?.otpInfo?.emailOtp?.kioskVerifiedUntil;
    if (verifiedUntil && new Date(verifiedUntil).getTime() > Date.now()) {
      checkInMethod = CheckInMethod.PHONE;
      await User.updateOne(
        { _id: profile.userId },
        { $set: { "otpInfo.emailOtp.kioskVerifiedUntil": null } }
      );
    } else if (process.env.NODE_ENV === "prod") {
      throw new AppError("staff_identification_required", 400);
    }
  } else {
    throw new AppError("staff_identification_required", 400);
  }

  if (!profile) throw new AppError("staff_identification_failed", 400);
  if (String(profile.branchId) !== String(branchId)) {
    throw new AppError("staff_not_at_kiosk_branch", 403);
  }

  return { profile, checkInMethod };
};

const loadActiveKioskBranch = async (branchId) => {
  const branch = await Branch.findById(branchId)
    .select("organizationId status")
    .lean();
  if (!branch) throw new AppError("branch_not_found", 404);
  if (branch.status !== BranchStatus.ACTIVE) {
    throw new AppError("branch_not_active", 403);
  }
  await assertAttendanceModule(branch.organizationId);
  return branch;
};

const previewActivationCodeForKiosk = async ({ branchId, activationCode }) => {
  await loadActiveKioskBranch(branchId);
  const record = await assertActivationCode({
    branchId,
    code: activationCode,
  });
  return {
    valid: true,
    branchId: record.branchId,
    organizationId: record.organizationId,
    expiresAt: record.expiresAt || null,
    kioskId: record.kioskId || null,
  };
};

const registerKiosk = async ({
  branchId,
  activationCode,
  deviceId,
  adminPin,
  receptionIdentifier,
  locationLabel,
  deviceType,
  fireEvacuation,
}) => {
  await loadActiveKioskBranch(branchId);

  if (!deviceId || !String(deviceId).trim()) {
    throw new AppError("kiosk_device_id_required", 400);
  }
  if (!/^\d{4,8}$/.test(String(adminPin))) {
    throw new AppError("invalid_kiosk_admin_pin", 400);
  }

  const type = parseDeviceType(deviceType);
  const nextFireEvacuation = parseOptionalBoolean(
    fireEvacuation,
    "invalid_fire_evacuation"
  );
  const trimmedDeviceId = String(deviceId).trim();
  const taken = await Kiosk.findOne({ deviceId: trimmedDeviceId }).lean();
  if (taken) throw new AppError("kiosk_device_already_registered", 409);

  const codeRecord = await verifyActivationCode({
    branchId,
    code: activationCode,
  });
  const adminPinHash = await bcrypt.hash(String(adminPin), 10);

  let kiosk;
  if (codeRecord.kioskId) {
    kiosk = await Kiosk.findOne({
      _id: codeRecord.kioskId,
      branchId,
    });
    if (!kiosk) throw new AppError("kiosk_not_found", 404);
    if (kiosk.setupStatus === KioskSetupStatus.REGISTERED && kiosk.deviceId) {
      throw new AppError("kiosk_device_already_registered", 409);
    }
    kiosk.deviceId = trimmedDeviceId;
    kiosk.adminPinHash = adminPinHash;
    kiosk.setupStatus = KioskSetupStatus.REGISTERED;
    kiosk.kioskMode = KioskMode.LOCKED;
    if (type) kiosk.deviceType = type;
    if (receptionIdentifier) kiosk.receptionIdentifier = receptionIdentifier;
    if (locationLabel) kiosk.locationLabel = locationLabel;
    kiosk.fireEvacuation =
      nextFireEvacuation !== undefined
        ? nextFireEvacuation
        : fireEvacuationEnabled(kiosk);
    await kiosk.save();
  } else {
    kiosk = await Kiosk.create({
      branchId,
      deviceId: trimmedDeviceId,
      adminPinHash,
      receptionIdentifier: receptionIdentifier || "",
      locationLabel: locationLabel || "",
      fireEvacuation:
        nextFireEvacuation !== undefined ? nextFireEvacuation : true,
      ...(type ? { deviceType: type } : {}),
      setupStatus: KioskSetupStatus.REGISTERED,
      kioskMode: KioskMode.LOCKED,
    });
  }

  if (codeRecord._id) {
    await BranchActivationCode.updateOne(
      { _id: codeRecord._id },
      { $set: { usedByKioskId: kiosk._id } }
    );
  }

  return kioskAuthPayload(kiosk);
};

const verifyKioskAdminPin = async ({ branchId, deviceId, adminPin }) => {
  if (!branchId) throw new AppError("branch_scope_required", 400);
  if (!deviceId || !String(deviceId).trim()) {
    throw new AppError("kiosk_device_id_required", 400);
  }
  if (!/^\d{4,8}$/.test(String(adminPin))) {
    throw new AppError("invalid_kiosk_admin_pin", 400);
  }

  const kiosk = await Kiosk.findOne({
    deviceId: String(deviceId).trim(),
    branchId,
  });

  if (!kiosk) throw new AppError("kiosk_not_found", 404);
  if (kiosk.setupStatus !== KioskSetupStatus.REGISTERED) {
    throw new AppError("kiosk_not_registered", 400);
  }
  if (
    !kiosk.adminPinHash ||
    !(await bcrypt.compare(String(adminPin), kiosk.adminPinHash))
  ) {
    throw new AppError("kiosk_admin_pin_incorrect", 400);
  }

  return kioskAuthPayload(kiosk);
};

const confirmKioskAdminPin = async ({ kiosk, adminPin }) => {
  if (!/^\d{4,8}$/.test(String(adminPin))) {
    throw new AppError("invalid_kiosk_admin_pin", 400);
  }

  let hash = kiosk?.adminPinHash;
  if (!hash && kiosk?._id) {
    const row = await Kiosk.findById(kiosk._id).select("adminPinHash").lean();
    hash = row?.adminPinHash;
  }
  if (!hash || !(await bcrypt.compare(String(adminPin), hash))) {
    throw new AppError("kiosk_admin_pin_incorrect", 400);
  }

  return { verified: true };
};

const assertKioskUnlocked = async (kioskOrId) => {
  const kiosk =
    kioskOrId && kioskOrId.kioskMode !== undefined
      ? kioskOrId
      : await Kiosk.findById(kioskOrId).select("kioskMode").lean();
  if (!kiosk) throw new AppError("kiosk_not_found", 404);
  if (kiosk.kioskMode === KioskMode.LOCKED) {
    throw new AppError("kiosk_locked", 403);
  }
};

const getKioskSession = async ({ kiosk, branch }) => {
  const shaped = sanitizeKiosk(kiosk);
  const [flags, organization] = await Promise.all([
    deviceKioskFlags(kiosk),
    organizationForKiosk(kiosk, branch),
  ]);
  return {
    kiosk: shaped,
    organization,
    branch: {
      _id: branch._id,
      name: branch.name,
      timezone: branch.timezone,
    },
    receptionIdentifier: shaped.receptionIdentifier || null,
    fireEvacuation: flags.fireEvacuation,
    evacuationActive: flags.evacuationActive,
  };
};

const updateKioskSettings = async ({ kiosk, branch, fireEvacuation }) => {
  const next = parseOptionalBoolean(
    fireEvacuation,
    "invalid_fire_evacuation"
  );
  if (next === undefined) throw new AppError("nothing_to_update", 400);

  const saved = await Kiosk.findByIdAndUpdate(
    kiosk._id,
    { $set: { fireEvacuation: next } },
    { new: true, runValidators: true }
  ).lean();
  if (!saved) throw new AppError("kiosk_not_found", 404);

  return getKioskSession({ kiosk: saved, branch });
};

const assertKioskFireEvacuationEnabled = (kiosk) => {
  if (!fireEvacuationEnabled(kiosk)) {
    throw new AppError("fire_evacuation_disabled", 403);
  }
};

const verifyKioskEmergencyPin = async ({ kiosk, branchId, emergencyPin }) => {
  assertKioskFireEvacuationEnabled(kiosk);
  const pin = String(emergencyPin == null ? "" : emergencyPin);
  if (!/^\d{6}$/.test(pin)) throw new AppError("invalid_emergency_pin", 400);

  const branch = await Branch.findById(branchId)
    .select("emergencyPinHash")
    .lean();
  if (!branch) throw new AppError("branch_not_found", 404);
  if (!branch.emergencyPinHash) throw new AppError("emergency_pin_not_set", 400);

  const ok = await bcrypt.compare(pin, branch.emergencyPinHash);
  if (!ok) throw new AppError("emergency_pin_incorrect", 400);

  return { verified: true };
};

const touchLastCheckIn = (kioskId) =>
  Kiosk.updateOne({ _id: kioskId }, { $set: { lastCheckInAt: new Date() } }).catch(
    () => {}
  );

const verifyStaffPinAtKiosk = async ({
  organizationId,
  branchId,
  kioskId,
  staffId,
  nfcTagId,
  employeeCode,
  pin,
}) => {
  await assertKioskUnlocked(kioskId);
  if (pin == null || String(pin) === "") {
    throw new AppError("staff_identification_required", 400);
  }

  const { profile } = await resolveStaffForKiosk({
    organizationId,
    branchId,
    staffId,
    nfcTagId,
    employeeCode,
    pin,
  });
  if (
    !profile.pinHash ||
    !(await bcrypt.compare(String(pin), profile.pinHash))
  ) {
    throw new AppError("staff_pin_incorrect", 400);
  }

  const [session, user] = await Promise.all([
    attendanceService.getOpenClockInSessionForStaff({
      staffProfile: profile,
    }),
    User.findById(profile.userId).select("name").lean(),
  ]);

  return {
    clockedIn: Boolean(session),
    staff: {
      staffId: profile._id,
      employeeCode: profile.employeeCode,
      name: user?.name || "",
      photoUrl: profile.photoUrl || "",
    },
    session,
  };
};

const clockInAtKiosk = async ({
  organizationId,
  branchId,
  kioskId,
  staffId,
  nfcTagId,
  employeeCode,
  pin,
  clientEventId,
  occurredAt,
  image,
}) => {
  await assertKioskUnlocked(kioskId);
  const { profile, checkInMethod } = await resolveStaffForKiosk({
    organizationId,
    branchId,
    staffId,
    nfcTagId,
    employeeCode,
    pin,
  });

  const attendance = await attendanceService.clockInForStaff({
    staffProfile: profile,
    organizationId,
    branchId,
    checkInMethod,
    clientEventId,
    occurredAt,
    image,
  });

  touchLastCheckIn(kioskId);
  recordKioskActivity({ kioskId, branchId, type: KioskActivityType.CHECK_IN, userId: profile.userId });
  return attendance;
};

const clockOutAtKiosk = async ({
  organizationId,
  branchId,
  kioskId,
  staffId,
  nfcTagId,
  employeeCode,
  pin,
  clientEventId,
  occurredAt,
}) => {
  await assertKioskUnlocked(kioskId);
  const { profile } = await resolveStaffForKiosk({
    organizationId,
    branchId,
    staffId,
    nfcTagId,
    employeeCode,
    pin,
  });

  const attendance = await attendanceService.clockOutForStaff({
    staffProfile: profile,
    branchId,
    clientEventId,
    occurredAt,
  });

  touchLastCheckIn(kioskId);
  recordKioskActivity({ kioskId, branchId, type: KioskActivityType.CHECK_OUT, userId: profile.userId });
  return attendance;
};

const listOnSiteAtKiosk = async ({ branchId, keyword, page, limit, skip }) =>
  attendanceService.listOnSiteForBranch({
    branchId,
    keyword,
    page,
    limit,
    skip,
  });

const getTodayAtKiosk = async ({
  organizationId,
  branchId,
  staffId,
  nfcTagId,
  employeeCode,
  pin,
}) => {
  const { profile } = await resolveStaffForKiosk({
    organizationId,
    branchId,
    staffId,
    nfcTagId,
    employeeCode,
    pin,
  });

  return attendanceService.getTodayAttendanceForStaff({
    staffProfile: profile,
    organizationId,
    branchId,
  });
};

/** Heartbeat younger than this is treated as online on the admin list. */
const HEARTBEAT_ONLINE_MS = 2 * 60 * 1000;

const parseSetupStatus = (value) => {
  if (value == null || String(value).trim() === "") return undefined;
  const status = String(value).trim().toLowerCase();
  if (!Object.values(KioskSetupStatus).includes(status)) {
    throw new AppError("invalid_kiosk_setup_status", 400);
  }
  return status;
};

const parseDeviceType = (value) => {
  if (value == null || value === "") return undefined;
  const type = String(value).trim().toLowerCase();
  if (!Object.values(KioskDeviceType).includes(type)) {
    throw new AppError("invalid_kiosk_device_type", 400);
  }
  return type;
};

const parseKioskMode = (value) => {
  if (value == null || value === "") return undefined;
  if (!Object.values(KioskMode).includes(value)) {
    throw new AppError("invalid_kiosk_mode", 400);
  }
  return value;
};

const parsePresence = (value) => {
  if (value == null || value === "") return undefined;
  const presence = String(value).trim().toLowerCase();
  if (presence !== "online" && presence !== "offline") {
    throw new AppError("invalid_kiosk_presence", 400);
  }
  return presence;
};

const heartbeatCutoff = () => new Date(Date.now() - HEARTBEAT_ONLINE_MS);

const applyPresenceMatch = (match, presence) => {
  if (!presence) return;
  const cutoff = heartbeatCutoff();
  if (presence === "online") {
    match.lastHeartbeatAt = { $gte: cutoff };
    return;
  }
  const offline = {
    $or: [{ lastHeartbeatAt: null }, { lastHeartbeatAt: { $lt: cutoff } }],
  };
  if (match.$or) {
    match.$and = [{ $or: match.$or }, offline];
    delete match.$or;
    return;
  }
  Object.assign(match, offline);
};

const orgBranchIds = async ({
  actor,
  organizationId,
  branchId,
  assertScope = assertMayManageStaff,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const scopedBranchId = scopeBranchFilter(standing, branchId);
  assertScope(standing, scopedBranchId);

  const branchFilter = { organizationId };
  if (scopedBranchId) {
    await assertBranchInOrganization(scopedBranchId, organizationId);
    branchFilter._id = scopedBranchId;
  }

  const branches = await Branch.find(branchFilter).select("_id").lean();
  return branches.map((row) => row._id);
};

const kioskListStages = () => [
  {
    $lookup: {
      from: Branch.collection.name,
      localField: "branchId",
      foreignField: "_id",
      as: "_branch",
    },
  },
  {
    $addFields: {
      presence: {
        $cond: [
          { $gte: ["$lastHeartbeatAt", heartbeatCutoff()] },
          "online",
          "offline",
        ],
      },
      branch: {
        $let: {
          vars: { b: { $arrayElemAt: ["$_branch", 0] } },
          in: {
            _id: "$$b._id",
            name: "$$b.name",
            code: "$$b.code",
          },
        },
      },
    },
  },
  {
    $project: {
      adminPinHash: 0,
      scanToken: 0,
      scanTokenExpiresAt: 0,
      _branch: 0,
    },
  },
];

const branchPublic = (branch) => {
  if (!branch) return null;
  const settings = branch.settings || {};
  return {
    _id: branch._id,
    name: branch.name,
    code: branch.code,
    timezone: branch.timezone,
    settings: {
      enableBreaks: Boolean(settings.enableBreaks),
      paidBreaks: Boolean(settings.paidBreaks),
      allowPhoneCheckIn: Boolean(settings.allowPhoneCheckIn),
      lateGraceMinutes: settings.lateGraceMinutes ?? 5,
      enableLeaveRequests: settings.enableLeaveRequests !== false,
    },
  };
};

const shapeAdminKiosk = (kiosk, branch) => {
  const lastHeartbeatAt = kiosk.lastHeartbeatAt;
  const site = branchPublic(branch);
  return {
    ...sanitizeKiosk(kiosk),
    presence:
      lastHeartbeatAt && lastHeartbeatAt >= heartbeatCutoff()
        ? "online"
        : "offline",
    branch: site
      ? {
          _id: site._id,
          name: site.name,
          code: site.code,
          ...(branch.timezone !== undefined || branch.settings
            ? { timezone: site.timezone, settings: site.settings }
            : {}),
        }
      : null,
  };
};

const emptyKioskList = (page, limit) => ({
  data: [],
  meta: {
    currentPage: page,
    totalPages: 0,
    totalRecords: 0,
    limit,
    total: 0,
    online: 0,
    offline: 0,
    locked: 0,
    pending: 0,
    registered: 0,
  },
});

const listKiosksForAdmin = async ({
  actor,
  organizationId,
  page,
  limit,
  skip,
  branchId,
  keyword,
  setupStatus,
  kioskMode,
  presence,
  deviceType,
}) => {
  const branchIds = await orgBranchIds({
    actor,
    organizationId,
    branchId,
    assertScope: assertMayConfigureOwnSite,
  });
  if (!branchIds.length) return emptyKioskList(page, limit);

  const match = { branchId: { $in: branchIds } };
  const countMatch = { branchId: { $in: branchIds } };

  const or = keywordOr(
    keyword,
    ["deviceId", "receptionIdentifier", "locationLabel"],
    { trim: true }
  );
  if (or) {
    match.$or = or;
    countMatch.$or = or;
  }

  const setup = parseSetupStatus(setupStatus);
  if (setup) match.setupStatus = setup;
  const mode = parseKioskMode(kioskMode);
  if (mode) match.kioskMode = mode;
  const type = parseDeviceType(deviceType);
  if (type) match.deviceType = type;
  applyPresenceMatch(match, parsePresence(presence));

  const cutoff = heartbeatCutoff();
  const { data, meta, result } = await paginateWithFacet({
    model: Kiosk,
    match,
    page,
    limit,
    skip,
    extraDataStages: kioskListStages(),
    extraFacets: {
      allCount: [{ $match: countMatch }, { $count: "count" }],
      onlineCount: [
        { $match: { ...countMatch, lastHeartbeatAt: { $gte: cutoff } } },
        { $count: "count" },
      ],
      lockedCount: [
        { $match: { ...countMatch, kioskMode: KioskMode.LOCKED } },
        { $count: "count" },
      ],
      pendingCount: [
        {
          $match: { ...countMatch, setupStatus: KioskSetupStatus.PENDING },
        },
        { $count: "count" },
      ],
      registeredCount: [
        {
          $match: { ...countMatch, setupStatus: KioskSetupStatus.REGISTERED },
        },
        { $count: "count" },
      ],
    },
  });

  const total = facetCount(result.allCount);
  const online = facetCount(result.onlineCount);
  return {
    data,
    meta: {
      ...meta,
      total,
      online,
      offline: Math.max(0, total - online),
      locked: facetCount(result.lockedCount),
      pending: facetCount(result.pendingCount),
      registered: facetCount(result.registeredCount),
    },
  };
};

const loadKioskVisitDetail = async (kioskId) => {
  const [row] = await VisitSession.aggregate([
    { $match: { kioskId } },
    {
      $facet: {
        onSite: [
          { $match: { status: VisitSessionStatus.ON_SITE } },
          { $count: "count" },
        ],
        checkIns: [
          { $match: { checkInAt: { $ne: null } } },
          { $count: "count" },
        ],
        checkOuts: [
          { $match: { checkOutAt: { $ne: null } } },
          { $count: "count" },
        ],
        recent: [
          { $sort: { createdAt: -1 } },
          { $limit: 10 },
          {
            $lookup: {
              from: ExternalPerson.collection.name,
              localField: "externalPersonId",
              foreignField: "_id",
              as: "_person",
            },
          },
          {
            $addFields: {
              _personDoc: { $arrayElemAt: ["$_person", 0] },
            },
          },
          {
            $project: {
              _id: 1,
              name: { $ifNull: ["$_personDoc.name", ""] },
              personType: 1,
              method: 1,
              status: 1,
              purposeOfVisit: 1,
              arrivedAt: 1,
              checkInAt: 1,
              checkOutAt: 1,
            },
          },
        ],
      },
    },
  ]);

  return {
    visitorsOnSite: facetCount(row?.onSite),
    visitorCheckIns: facetCount(row?.checkIns),
    visitorCheckOuts: facetCount(row?.checkOuts),
    recentVisits: row?.recent || [],
  };
};

const getKioskForAdmin = async ({ actor, organizationId, kioskId }) => {
  const kiosk = await Kiosk.findById(kioskId).lean();
  if (!kiosk) throw new AppError("kiosk_not_found", 404);

  await assertBranchInOrganization(kiosk.branchId, organizationId);
  const standing = await actorStanding(actor, organizationId);
  const scoped = scopeBranchFilter(standing, kiosk.branchId);
  if (scoped && String(scoped) !== String(kiosk.branchId)) {
    throw new AppError("outside_managed_branch", 403);
  }
  assertMayManageStaff(standing, kiosk.branchId);

  const [branch, visits] = await Promise.all([
    Branch.findById(kiosk.branchId)
      .select("_id name code timezone settings")
      .lean(),
    loadKioskVisitDetail(kiosk._id),
  ]);

  return {
    ...shapeAdminKiosk(kiosk, branch),
    ...visits,
  };
};

const createKioskForAdmin = async ({
  actor,
  organizationId,
  branchId,
  receptionIdentifier,
  locationLabel,
  deviceType,
}) => {
  if (!receptionIdentifier || !String(receptionIdentifier).trim()) {
    throw new AppError("kiosk_name_required", 400);
  }
  await orgBranchIds({ actor, organizationId, branchId });
  await assertBranchInOrganization(branchId, organizationId);
  await assertAttendanceModule(organizationId);

  const type = parseDeviceType(deviceType);
  const kiosk = await Kiosk.create({
    branchId,
    receptionIdentifier: String(receptionIdentifier).trim(),
    locationLabel: locationLabel ? String(locationLabel).trim() : "",
    ...(type ? { deviceType: type } : {}),
    setupStatus: KioskSetupStatus.PENDING,
    kioskMode: KioskMode.SETUP,
  });

  const issued = await issueActivationCode({
    branchId,
    organizationId,
    issuedByUserId: actor._id,
    kioskId: kiosk._id,
  });

  const branch = await Branch.findById(branchId)
    .select("_id name code timezone settings")
    .lean();

  return {
    ...shapeAdminKiosk(kiosk.toObject(), branch),
    code: issued.code,
    expiresAt: issued.expiresAt,
  };
};

const updateKioskForAdmin = async ({
  actor,
  organizationId,
  kioskId,
  receptionIdentifier,
  locationLabel,
  deviceType,
  branchId,
  fireEvacuation,
}) => {
  const current = await getKioskForAdmin({ actor, organizationId, kioskId });
  const update = {};
  const nextFireEvacuation = parseOptionalBoolean(
    fireEvacuation,
    "invalid_fire_evacuation"
  );
  if (nextFireEvacuation !== undefined) {
    update.fireEvacuation = nextFireEvacuation;
  }
  if (receptionIdentifier !== undefined) {
    if (!String(receptionIdentifier).trim()) {
      throw new AppError("kiosk_name_required", 400);
    }
    update.receptionIdentifier = String(receptionIdentifier).trim();
  }
  if (locationLabel !== undefined) {
    update.locationLabel = String(locationLabel).trim();
  }
  if (deviceType !== undefined) {
    const type = parseDeviceType(deviceType);
    if (!type) throw new AppError("invalid_kiosk_device_type", 400);
    update.deviceType = type;
  }
  if (branchId !== undefined) {
    await orgBranchIds({ actor, organizationId, branchId });
    await assertBranchInOrganization(branchId, organizationId);
    update.branchId = branchId;
  }
  if (!Object.keys(update).length) throw new AppError("nothing_to_update", 400);

  const saved = await Kiosk.findByIdAndUpdate(
    kioskId,
    { $set: update },
    { new: true, runValidators: true }
  ).lean();
  if (!saved) throw new AppError("kiosk_not_found", 404);

  const branch = await Branch.findById(saved.branchId)
    .select("_id name code timezone settings")
    .lean();
  return { ...shapeAdminKiosk(saved, branch), visitorsOnSite: current.visitorsOnSite };
};

const toggleKioskLockForAdmin = async ({ actor, organizationId, kioskId }) => {
  await getKioskForAdmin({ actor, organizationId, kioskId });
  const current = await Kiosk.findById(kioskId).select("branchId kioskMode").lean();
  if (!current) throw new AppError("kiosk_not_found", 404);

  const nextMode =
    current.kioskMode === KioskMode.LOCKED ? KioskMode.SETUP : KioskMode.LOCKED;

  const saved = await Kiosk.findByIdAndUpdate(
    kioskId,
    { $set: { kioskMode: nextMode } },
    { new: true, runValidators: true }
  ).lean();
  const branch = await Branch.findById(saved.branchId)
    .select("_id name code timezone settings")
    .lean();
  return shapeAdminKiosk(saved, branch);
};

module.exports = {
  publicOrganization,
  searchBranchesForKiosk,
  searchStaffForKiosk,
  getStaffPreviewForKiosk,
  requestKioskCheckInOtp,
  verifyKioskCheckInOtp,
  getKioskQr,
  scanKioskFromPhone,
  scanContractorFromPhone,
  scanFamilyFromPhone,
  getPendingPairing,
  confirmPairingAndClockIn,
  cancelPairing,
  previewActivationCodeForKiosk,
  registerKiosk,
  verifyKioskAdminPin,
  confirmKioskAdminPin,
  getKioskSession,
  updateKioskSettings,
  assertKioskFireEvacuationEnabled,
  verifyKioskEmergencyPin,
  verifyStaffPinAtKiosk,
  clockInAtKiosk,
  clockOutAtKiosk,
  getTodayAtKiosk,
  listOnSiteAtKiosk,
  listKiosksForAdmin,
  getKioskForAdmin,
  createKioskForAdmin,
  updateKioskForAdmin,
  toggleKioskLockForAdmin,
  assertAttendanceModule,
};
