const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const moment = require("moment-timezone");
const mongoose = require("mongoose");
const { Resident } = require("@models/Resident");
const { Branch } = require("@models/Branch");
const { PeepRecord } = require("@models/PeepRecord");
const { FloorPlan } = require("@models/FloorPlan");
const { FloorPlanPin } = require("@models/FloorPlanPin");
const { FamilyMember } = require("@models/FamilyMember");
const { User } = require("@models/UserModel");
const { paginateWithFacet, keywordOr, facetCount } = require("@utils/paginate");
const { AppError } = require("@services/_errors/AppError");
const { FamilyVisit } = require("@models/FamilyVisit");
const { Invitation } = require("@models/Invitation");
const { NotificationTypes } = require("@models/Notifications");
const {
  AdmissionStatus,
  CareLevel,
  ResidentDischargeReason,
  FamilyMemberStatus,
  FamilyVisitStatus,
  InvitationStatus,
} = require("@models/domainEnums");
const {
  notify,
  familyOf,
  quietly,
} = require("@appServices/family/familyNotify");
const {
  RESIDENT_HANDLER_ROLES,
  actorStanding,
  assertMayAccessResidents,
  assertBranchInOrganization,
  scopeBranchFilter,
} = require("./residentAccess");
const {
  revokeResidentInvitations,
} = require("@adminServices/visitors/accountInvitationToken");
const { savePeepForResident } = require("@adminServices/peep/peepRecordService");
const { listPeepQuestions } = require("@adminServices/peep/peepQuestionService");
const { inTransaction } = require("@appServices/family/familyLinkActions");
const { encryptPasscode, decryptPasscode } = require("./residentPasscodeCrypto");

const PASSCODE_PATTERN = /^\d{4,32}$/;
const QR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_TZ = "Europe/London";
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const STATUS_ALIASES = {
  active: AdmissionStatus.ADMITTED,
  inactive: AdmissionStatus.DISCHARGED,
  [AdmissionStatus.ADMITTED]: AdmissionStatus.ADMITTED,
  [AdmissionStatus.DISCHARGED]: AdmissionStatus.DISCHARGED,
};

const parseAdmissionStatus = (value) => {
  if (value == null || value === "") return undefined;
  const status = STATUS_ALIASES[String(value).trim().toLowerCase()];
  if (!status) throw new AppError("invalid_admission_status", 400);
  return status;
};

const parseCareLevel = (value) => {
  if (value == null || value === "") return undefined;
  const level = String(value).trim().toLowerCase();
  if (!Object.values(CareLevel).includes(level)) {
    throw new AppError("invalid_care_level", 400);
  }
  return level;
};

const assertPasscodeShape = (value) => {
  const passcode = String(value).trim();
  if (!PASSCODE_PATTERN.test(passcode)) {
    throw new AppError("invalid_resident_passcode", 400);
  }
  return passcode;
};

const generateQrToken = async () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const token = Array.from(crypto.randomBytes(10))
      .map((byte) => QR_ALPHABET[byte % QR_ALPHABET.length])
      .join("");
    const exists = await Resident.exists({ qrToken: token });
    if (!exists) return token;
  }
  throw new AppError("resident_qr_generation_failed", 500);
};

/** Photo sharing is a yes or no; anything else is refused rather than guessed. */
const parsePhotographyConsent = (value) => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new AppError("invalid_photography_consent", 400);
};

const branchSummary = (branch) =>
  branch ? { _id: branch._id, name: branch.name, code: branch.code } : null;

const toPublicResident = (doc, extras = {}) => {
  if (!doc) return doc;
  const { visitorPasscodeHash, visitorPasscodeEncrypted, ...rest } = doc;
  return {
    ...rest,
    hasVisitorPasscode: Boolean(
      visitorPasscodeHash ||
      doc.visitorPasscodeSetAt ||
      doc.visitorPasscodeRequired,
    ),
    ...extras,
  };
};

const requireResidentInOrg = async ({
  actor,
  organizationId,
  residentId,
  manage = false,
}) => {
  const resident = await Resident.findOne({
    _id: residentId,
    organizationId,
  }).lean();
  if (!resident) throw new AppError("resident_not_found", 404);

  const standing = await actorStanding(actor, organizationId);
  if (manage) {
    assertMayAccessResidents(standing, resident.branchId);
  } else {
    const scoped = scopeBranchFilter(standing, resident.branchId);
    if (scoped && String(scoped) !== String(resident.branchId)) {
      throw new AppError("outside_managed_branch", 403);
    }
  }
  return { resident, standing };
};

const loadBranch = async ({ actor, organizationId, branchId, manage }) => {
  if (!branchId) throw new AppError("branch_required", 400);
  await assertBranchInOrganization(branchId, organizationId);
  const standing = await actorStanding(actor, organizationId);
  if (manage) assertMayAccessResidents(standing, branchId);
  const branch = await Branch.findOne({ _id: branchId, organizationId })
    .select("_id name code organizationId timezone")
    .lean();
  if (!branch) throw new AppError("branch_not_found", 404);
  return { branch, standing };
};

const answersAddedOf = (record) =>
  Boolean(record && ((record.answers && record.answers.length) || record.answeredAt));

const questionsForOrg = async (actor, organizationId) => {
  if (!actor || !organizationId) return [];
  return listPeepQuestions({ actor, organizationId });
};

const peepReviewStatus = (reviewDueAt, now = new Date()) => {
  if (!reviewDueAt) return "notSet";
  return new Date(reviewDueAt) > now ? "inDate" : "outOfDate";
};

const parsePeepReview = (value) => {
  if (value == null || String(value).trim() === "" || String(value).trim() === "all") {
    return null;
  }
  const key = String(value).trim();
  if (key !== "inDate" && key !== "due") {
    throw new AppError("invalid_peep_review_filter", 400);
  }
  return key;
};

const peepReviewMatch = (peepReview, now) => {
  if (peepReview === "inDate") return { _reviewDueAt: { $gt: now } };
  if (peepReview === "due") {
    return { _reviewDueAt: { $ne: null, $lte: now } };
  }
  return {};
};

const peepDueLookupStages = [
  {
    $lookup: {
      from: PeepRecord.collection.name,
      localField: "_id",
      foreignField: "residentId",
      pipeline: [{ $project: { reviewDueAt: 1 } }],
      as: "_peepDue",
    },
  },
  {
    $addFields: {
      _reviewDueAt: { $arrayElemAt: ["$_peepDue.reviewDueAt", 0] },
    },
  },
];

const toDetailPeep = (record, questions = []) => {
  if (!record) {
    return {
      recorded: false,
      answersAdded: false,
      reviewStatus: "notSet",
      questions,
    };
  }
  const { __v, ...rest } = record;
  return {
    ...rest,
    recorded: true,
    answersAdded: answersAddedOf(record),
    level: record.peepLevel ?? null,
    reviewStatus: peepReviewStatus(record.reviewDueAt),
    questions,
  };
};

const attachPeep = async (resident, actor) => {
  const [peep, questions] = await Promise.all([
    PeepRecord.findOne({ residentId: resident._id }).lean(),
    questionsForOrg(actor, resident.organizationId),
  ]);
  return toPublicResident(resident, {
    peep: toDetailPeep(peep, questions),
  });
};

/** Null when none is set, or when it was saved before passcodes could be shown. */
const readPasscode = (encrypted) => {
  if (!encrypted) return null;
  try {
    return decryptPasscode(encrypted);
  } catch {
    return null;
  }
};

const withPasscode = ({ visitorPasscodeEncrypted, ...resident }) => ({
  ...resident,
  visitorPasscode: readPasscode(visitorPasscodeEncrypted),
});

const LIST_SORTS = new Set(["roomNumber", "name", "createdAt"]);

const roomSortFieldsStage = {
  $addFields: {
    _roomFloor: {
      $convert: {
        input: {
          $let: {
            vars: {
              found: {
                $regexFind: {
                  input: {
                    $toUpper: {
                      $trim: { input: { $ifNull: ["$roomNumber", ""] } },
                    },
                  },
                  regex: /^\D*(\d+)/,
                },
              },
            },
            in: { $arrayElemAt: ["$$found.captures", 0] },
          },
        },
        to: "int",
        onError: 0,
        onNull: 0,
      },
    },
    _roomSuffix: {
      $let: {
        vars: {
          raw: {
            $toUpper: {
              $trim: { input: { $ifNull: ["$roomNumber", ""] } },
            },
          },
        },
        in: {
          $let: {
            vars: {
              found: {
                $regexFind: { input: "$$raw", regex: /^\D*\d+(.*)$/ },
              },
            },
            in: {
              $ifNull: [{ $arrayElemAt: ["$$found.captures", 0] }, "$$raw"],
            },
          },
        },
      },
    },
  },
};

const parseListSort = (sort, order) => {
  const key =
    sort == null || String(sort).trim() === ""
      ? "createdAt"
      : String(sort).trim();
  if (!LIST_SORTS.has(key)) throw new AppError("invalid_sort", 400);
  const dirRaw =
    order == null || String(order).trim() === ""
      ? key === "createdAt"
        ? "desc"
        : "asc"
      : String(order).trim().toLowerCase();
  if (dirRaw !== "asc" && dirRaw !== "desc") {
    throw new AppError("invalid_order", 400);
  }
  const dir = dirRaw === "desc" ? -1 : 1;
  if (key === "roomNumber") {
    return {
      sort: { _roomFloor: dir, _roomSuffix: dir, name: 1, _id: 1 },
      afterMatchStages: [roomSortFieldsStage],
    };
  }
  if (key === "name") {
    return { sort: { name: dir, _id: 1 }, afterMatchStages: [] };
  }
  return { sort: { createdAt: dir, _id: dir }, afterMatchStages: [] };
};

const listResidents = async ({
  actor,
  organizationId,
  page,
  limit,
  skip,
  branchId,
  admissionStatus,
  keyword,
  peepReview: requestedPeepReview,
  sort,
  order,
}) => {
  const standing = await actorStanding(actor, organizationId);
  assertMayAccessResidents(standing, scopeBranchFilter(standing, branchId));

  // Staff share this list but never receive the passcode.
  const showPasscode = RESIDENT_HANDLER_ROLES.includes(standing.role);

  const scopedBranchId = scopeBranchFilter(standing, branchId);
  if (scopedBranchId) {
    await assertBranchInOrganization(scopedBranchId, organizationId);
  }

  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
  };
  if (scopedBranchId) {
    match.branchId = new mongoose.Types.ObjectId(String(scopedBranchId));
  }

  const status = parseAdmissionStatus(admissionStatus);
  const peepReview = parsePeepReview(requestedPeepReview);
  const now = new Date();
  const countMatch = { ...match };
  if (status) match.admissionStatus = status;
  Object.assign(match, peepReviewMatch(peepReview, now));

  const or = keywordOr(keyword, ["name", "email", "roomNumber", "phone"], {
    trim: true,
  });
  if (or) {
    match.$or = or;
    countMatch.$or = or;
  }

  const branchLookup = [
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
        hasVisitorPasscode: {
          $gt: [{ $strLenCP: { $ifNull: ["$visitorPasscodeHash", ""] } }, 0],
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
      $lookup: {
        from: PeepRecord.collection.name,
        localField: "_id",
        foreignField: "residentId",
        pipeline: [
          {
            $project: {
              _id: 1,
              reviewDueAt: 1,
              lastReviewedAt: 1,
              consentStatus: 1,
              peepLevel: 1,
              status: 1,
              score: 1,
              answersAdded: {
                $gt: [{ $size: { $ifNull: ["$answers", []] } }, 0],
              },
            },
          },
          { $limit: 1 },
        ],
        as: "_peep",
      },
    },
    {
      $addFields: {
        peep: {
          $let: {
            vars: { p: { $arrayElemAt: ["$_peep", 0] } },
            in: {
              $cond: [
                { $ifNull: ["$$p._id", false] },
                {
                  _id: "$$p._id",
                  recorded: true,
                  answersAdded: "$$p.answersAdded",
                  status: "$$p.status",
                  level: "$$p.peepLevel",
                  score: "$$p.score",
                  reviewDueAt: "$$p.reviewDueAt",
                  lastReviewedAt: "$$p.lastReviewedAt",
                  reviewStatus: {
                    $cond: [
                      { $not: ["$$p.reviewDueAt"] },
                      "notSet",
                      {
                        $cond: [
                          { $gt: ["$$p.reviewDueAt", now] },
                          "inDate",
                          "outOfDate",
                        ],
                      },
                    ],
                  },
                  consentStatus: "$$p.consentStatus",
                },
                {
                  recorded: false,
                  answersAdded: false,
                  reviewStatus: "notSet",
                  lastReviewedAt: null,
                },
              ],
            },
          },
        },
      },
    },
    {
      $project: {
        visitorPasscodeHash: 0,
        ...(showPasscode ? {} : { visitorPasscodeEncrypted: 0 }),
        _branch: 0,
        _peep: 0,
        _peepDue: 0,
        _reviewDueAt: 0,
        _roomFloor: 0,
        _roomSuffix: 0,
      },
    },
  ];

  const listingSort = parseListSort(sort, order);
  const { data, meta, result } = await paginateWithFacet({
    model: Resident,
    match,
    page,
    limit,
    skip,
    sort: listingSort.sort,
    preStages: peepReview ? peepDueLookupStages : [],
    afterMatchStages: listingSort.afterMatchStages,
    extraDataStages: branchLookup,
    extraFacets: {
      admittedCount: [
        {
          $match: { ...countMatch, admissionStatus: AdmissionStatus.ADMITTED },
        },
        { $count: "count" },
      ],
      dischargedCount: [
        {
          $match: {
            ...countMatch,
            admissionStatus: AdmissionStatus.DISCHARGED,
          },
        },
        { $count: "count" },
      ],
      peepCounts: [
        { $match: countMatch },
        {
          $lookup: {
            from: PeepRecord.collection.name,
            localField: "_id",
            foreignField: "residentId",
            pipeline: [{ $project: { reviewDueAt: 1 } }],
            as: "_p",
          },
        },
        { $unwind: { path: "$_p", preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: null,
            withPeep: {
              $sum: { $cond: [{ $ne: ["$_p.reviewDueAt", null] }, 1, 0] },
            },
            inDate: {
              $sum: { $cond: [{ $gt: ["$_p.reviewDueAt", now] }, 1, 0] },
            },
            due: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ["$_p.reviewDueAt", null] },
                      { $lte: ["$_p.reviewDueAt", now] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ],
    },
  });

  const peepRow = result.peepCounts?.[0] || {};
  return {
    data: showPasscode ? data.map(withPasscode) : data,
    meta: {
      ...meta,
      admitted: facetCount(result.admittedCount),
      discharged: facetCount(result.dischargedCount),
      peepCounts: {
        withPeep: peepRow.withPeep || 0,
        inDate: peepRow.inDate || 0,
        due: peepRow.due || 0,
      },
    },
  };
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const formatShortDate = (value) => {
  if (!value || Number.isNaN(new Date(value).getTime())) return "";
  const date = new Date(value);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
};

const familyDetail = async (resident) => {
  const [facet] = await FamilyMember.aggregate([
    {
      $match: {
        residentId: resident._id,
        status: FamilyMemberStatus.ACTIVE,
      },
    },
    {
      $facet: {
        count: [{ $count: "n" }],
        kin: [
          { $match: { isNextOfKin: true } },
          {
            $lookup: {
              from: User.collection.name,
              localField: "userId",
              foreignField: "_id",
              as: "user",
            },
          },
          { $limit: 1 },
        ],
      },
    },
  ]);
  const agreed = Boolean(resident.photographyConsent);
  const agreedAt = agreed ? resident.photographyConsentCheckedAt ?? null : null;
  const kinUser = facet?.kin?.[0]?.user?.[0];

  return {
    photoSharing: {
      agreed,
      agreedAt,
      label: agreed
        ? `Agreed ${formatShortDate(agreedAt)}`.trim()
        : "Not agreed",
    },
    nextOfKinName: kinUser?.name || "",
    memberCount: facet?.count?.[0]?.n || 0,
    visitingPassword: {
      required: Boolean(resident.visitorPasscodeRequired),
      setAt: resident.visitorPasscodeSetAt ?? null,
    },
  };
};

const loadFloorForResident = async (residentId) => {
  const [pin] = await FloorPlanPin.aggregate([
    { $match: { residentId } },
    { $sort: { updatedAt: -1 } },
    { $limit: 1 },
    {
      $lookup: {
        from: FloorPlan.collection.name,
        localField: "floorPlanId",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1 } }],
        as: "_plan",
      },
    },
    {
      $project: {
        _id: 0,
        floorPlanId: 1,
        floorName: {
          $ifNull: [{ $arrayElemAt: ["$_plan.name", 0] }, ""],
        },
      },
    },
  ]);
  return {
    floorPlanId: pin?.floorPlanId || null,
    floorName: pin?.floorName || "",
  };
};

const getResident = async ({ actor, organizationId, residentId }) => {
  const { resident, standing } = await requireResidentInOrg({
    actor,
    organizationId,
    residentId,
  });
  const showPasscode = RESIDENT_HANDLER_ROLES.includes(standing.role);
  const [branch, withPeep, family, floor, secrets] = await Promise.all([
    Branch.findById(resident.branchId).select("_id name code").lean(),
    attachPeep(resident, actor),
    familyDetail(resident),
    loadFloorForResident(resident._id),
    showPasscode
      ? Resident.findById(resident._id)
          .select("+visitorPasscodeEncrypted")
          .lean()
      : null,
  ]);
  return {
    ...withPeep,
    branch: branchSummary(branch),
    family,
    ...floor,
    visitorPasscode: showPasscode
      ? readPasscode(secrets?.visitorPasscodeEncrypted)
      : null,
  };
};

const applyPasscodeFields = async (payload, visitorPasscode) => {
  if (visitorPasscode === undefined) return payload;
  if (visitorPasscode === null || String(visitorPasscode).trim() === "") {
    payload.visitorPasscodeRequired = false;
    payload.visitorPasscodeHash = null;
    payload.visitorPasscodeEncrypted = null;
    payload.visitorPasscodeSetAt = null;
    return payload;
  }
  const passcode = assertPasscodeShape(visitorPasscode);
  payload.visitorPasscodeHash = await bcrypt.hash(passcode, 10);
  payload.visitorPasscodeEncrypted = encryptPasscode(passcode);
  payload.visitorPasscodeRequired = true;
  payload.visitorPasscodeSetAt = new Date();
  return payload;
};

/** Undefined when no PEEP was sent. */
const parsePeepInput = (peep) => {
  if (peep == null) return undefined;
  if (typeof peep !== "object" || Array.isArray(peep)) {
    throw new AppError("invalid_peep", 400);
  }
  return peep;
};

const createResident = async ({
  actor,
  organizationId,
  branchId,
  name,
  email,
  phone,
  photoUrl,
  roomNumber,
  careLevel,
  admissionStatus,
  admittedAt,
  visitorPasscode,
  photographyConsent,
  peep,
}) => {
  const peepInput = parsePeepInput(peep);
  const { branch, standing } = await loadBranch({
    actor,
    organizationId,
    branchId,
    manage: true,
  });

  if (!name || !String(name).trim()) throw new AppError("name_required", 400);
  if (!roomNumber || !String(roomNumber).trim()) {
    throw new AppError("room_number_required", 400);
  }

  const status =
    parseAdmissionStatus(admissionStatus) || AdmissionStatus.ADMITTED;
  const parsedAdmittedAt =
    status === AdmissionStatus.ADMITTED
      ? admittedAt === undefined
        ? new Date()
        : await resolveAdmittedAt({ admittedAt, branch })
      : null;

  const payload = {
    organizationId: branch.organizationId,
    branchId: branch._id,
    name: String(name).trim(),
    email: email ? String(email).trim().toLowerCase() : "",
    phone: phone ? String(phone).trim() : "",
    photoUrl: photoUrl || "",
    roomNumber: String(roomNumber).trim(),
    admissionStatus: status,
    admittedAt: parsedAdmittedAt,
    qrToken: await generateQrToken(),
    photographyConsent:
      photographyConsent === undefined
        ? false
        : parsePhotographyConsent(photographyConsent),
    photographyConsentCheckedAt:
      photographyConsent === undefined ? null : new Date(),
    photographyConsentRecordedBy:
      photographyConsent === undefined ? null : actor?._id || null,
  };

  const level = parseCareLevel(careLevel);
  if (level) payload.careLevel = level;

  await applyPasscodeFields(payload, visitorPasscode);

  let resident;
  let savedPeep = null;
  if (peepInput) {
    await inTransaction(async (session) => {
      [resident] = await Resident.create([payload], { session });
      savedPeep = await savePeepForResident({
        standing,
        resident,
        input: peepInput,
        session,
        actorId: actor?._id,
      });
    });
  } else {
    resident = await Resident.create(payload);
  }

  const questions = await questionsForOrg(actor, branch.organizationId);
  return toPublicResident(resident.toObject(), {
    peep: toDetailPeep(savedPeep, questions),
    branch: branchSummary(branch),
  });
};

const updateResident = async ({
  actor,
  organizationId,
  residentId,
  name,
  email,
  phone,
  photoUrl,
  roomNumber,
  careLevel,
  admissionStatus,
  admittedAt,
  branchId,
  photographyConsent,
  peep,
}) => {
  const peepInput = parsePeepInput(peep);
  const { resident, standing } = await requireResidentInOrg({
    actor,
    organizationId,
    residentId,
    manage: true,
  });

  const update = {};
  if (name !== undefined) {
    if (!String(name).trim()) throw new AppError("name_required", 400);
    update.name = String(name).trim();
  }
  if (email !== undefined) update.email = String(email).trim().toLowerCase();
  if (phone !== undefined) update.phone = String(phone).trim();
  if (photoUrl !== undefined) update.photoUrl = photoUrl || "";
  if (roomNumber !== undefined) {
    if (!String(roomNumber).trim())
      throw new AppError("room_number_required", 400);
    update.roomNumber = String(roomNumber).trim();
  }
  if (careLevel !== undefined) {
    const level = parseCareLevel(careLevel);
    if (!level) throw new AppError("invalid_care_level", 400);
    update.careLevel = level;
  }
  if (photographyConsent !== undefined) {
    update.photographyConsent = parsePhotographyConsent(photographyConsent);
    update.photographyConsentCheckedAt = new Date();
    update.photographyConsentRecordedBy = actor?._id || null;
    if (update.photographyConsent) {
      update.photoSharingStoppedAt = null;
    } else if (resident.photographyConsent === true) {
      update.photoSharingStoppedAt = update.photographyConsentCheckedAt;
    }
  }
  if (admissionStatus !== undefined) {
    update.admissionStatus = parseAdmissionStatus(admissionStatus);
    if (
      update.admissionStatus === AdmissionStatus.ADMITTED &&
      resident.admissionStatus !== AdmissionStatus.ADMITTED &&
      admittedAt === undefined
    ) {
      update.admittedAt = new Date();
    }
  }
  if (admittedAt !== undefined) {
    update.admittedAt = await resolveAdmittedAt({
      admittedAt,
      branchId: branchId || resident.branchId,
    });
  }
  if (branchId !== undefined) {
    const { branch } = await loadBranch({
      actor,
      organizationId,
      branchId,
      manage: true,
    });
    update.branchId = branch._id;
  }

  if (!Object.keys(update).length && !peepInput) {
    throw new AppError("nothing_to_update", 400);
  }

  const saveResident = async (session) => {
    const doc = await Resident.findOneAndUpdate(
      { _id: residentId, organizationId },
      { $set: update },
      { new: true, runValidators: true, session },
    ).lean();
    if (!doc) throw new AppError("resident_not_found", 404);
    return doc;
  };

  let saved;
  let savedPeep;
  if (peepInput) {
    await inTransaction(async (session) => {
      saved = await saveResident(session);
      savedPeep = await savePeepForResident({
        standing,
        resident: saved,
        input: peepInput,
        session,
        actorId: actor?._id,
      });
    });
  } else {
    saved = await saveResident();
  }

  const branch = await Branch.findById(saved.branchId)
    .select("_id name code")
    .lean();
  const questions = await questionsForOrg(actor, organizationId);
  const withPeep = savedPeep
    ? toPublicResident(saved, { peep: toDetailPeep(savedPeep, questions) })
    : await attachPeep(saved, actor);
  return { ...withPeep, branch: branchSummary(branch) };
};

const setVisitorPasscode = async ({
  actor,
  organizationId,
  residentId,
  visitorPasscode,
}) => {
  await requireResidentInOrg({
    actor,
    organizationId,
    residentId,
    manage: true,
  });

  if (visitorPasscode === undefined) {
    throw new AppError("resident_passcode_required", 400);
  }

  const fields = await applyPasscodeFields({}, visitorPasscode);
  const saved = await Resident.findOneAndUpdate(
    { _id: residentId, organizationId },
    { $set: fields },
    { new: true, runValidators: true },
  ).lean();
  if (!saved) throw new AppError("resident_not_found", 404);

  return toPublicResident(saved);
};

const verifyVisitorPasscode = async ({
  actor,
  organizationId,
  residentId,
  visitorPasscode,
}) => {
  const { resident } = await requireResidentInOrg({
    actor,
    organizationId,
    residentId,
  });

  const withHash = await Resident.findById(resident._id)
    .select("+visitorPasscodeHash visitorPasscodeRequired")
    .lean();

  if (!withHash?.visitorPasscodeRequired || !withHash.visitorPasscodeHash) {
    throw new AppError("resident_passcode_not_set", 400);
  }
  if (!visitorPasscode) throw new AppError("resident_passcode_required", 400);

  const ok = await bcrypt.compare(
    String(visitorPasscode).trim(),
    withHash.visitorPasscodeHash,
  );
  if (!ok) throw new AppError("resident_passcode_invalid", 403);
  return { ok: true };
};

const FAMILY_ACCESS_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const TABS = ["all", "restricted", "out"];
const OPEN_VISIT_STATUSES = [
  FamilyVisitStatus.REQUESTED,
  FamilyVisitStatus.CONFIRMED,
  FamilyVisitStatus.INVITED,
];
const OPEN_PASS_STATUSES = [
  InvitationStatus.PENDING,
  InvitationStatus.AWAITING_GUEST,
  InvitationStatus.ACCEPTED,
];

const toId = (value) => new mongoose.Types.ObjectId(String(value));

const parseTab = (value) => {
  if (value == null || value === "") return "all";
  const tab = String(value).trim().toLowerCase();
  if (!TABS.includes(tab)) throw new AppError("invalid_resident_tab", 400);
  return tab;
};

const parseAdmission = (value) => {
  if (value == null || value === "") return AdmissionStatus.ADMITTED;
  const status = String(value).trim().toLowerCase();
  if (!Object.values(AdmissionStatus).includes(status)) {
    throw new AppError("invalid_admission_status", 400);
  }
  return status;
};

const parseFlag = (value, key) => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new AppError(key, 400);
};

const parseDate = (value, key) => {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new AppError(key, 400);
  return date;
};

const timezoneOf = (branch) => branch?.timezone || DEFAULT_TZ;

const parseAdmittedAt = (value, timezone) => {
  if (value == null || value === "") return null;
  const tz = timezone || DEFAULT_TZ;
  const raw = String(value).trim();
  const parsed = DATE_ONLY.test(raw)
    ? moment.tz(raw, "YYYY-MM-DD", true, tz)
    : moment.tz(raw, moment.ISO_8601, true, tz);
  if (!parsed.isValid()) throw new AppError("invalid_admitted_at", 400);
  if (parsed.clone().startOf("day").isBefore(moment.tz(tz).startOf("day"))) {
    throw new AppError("admitted_at_in_the_past", 400);
  }
  return parsed.toDate();
};

const resolveAdmittedAt = async ({ admittedAt, branch, branchId }) => {
  if (admittedAt === undefined) return undefined;
  let tz = timezoneOf(branch);
  if (!branch && branchId) {
    const site = await Branch.findById(branchId).select("timezone").lean();
    tz = timezoneOf(site);
  }
  const parsed = parseAdmittedAt(admittedAt, tz);
  if (parsed == null) throw new AppError("invalid_admitted_at", 400);
  return parsed;
};

const parseDischargeReason = (value) => {
  const reason = String(value ?? "").trim();
  if (!Object.values(ResidentDischargeReason).includes(reason)) {
    throw new AppError("invalid_discharge_reason", 400);
  }
  return reason;
};

const toPeep = (record) => ({
  recorded: Boolean(record),
  answersAdded: answersAddedOf(record),
  status: record?.status || null,
  level: record?.peepLevel || null,
  score: record?.score ?? null,
  reviewDueAt: record?.reviewDueAt || null,
  lastReviewedAt: record?.lastReviewedAt || null,
  reviewStatus: peepReviewStatus(record?.reviewDueAt),
  mobility: record?.mobilityNotes || "",
  equipment: record?.equipmentRequired || "",
  assistance: record?.assistanceRequired || "",
});

const loadPeepByResident = async (residents) => {
  const records = await PeepRecord.find({
    residentId: { $in: residents.map((resident) => resident._id) },
  })
    .select(
      "residentId peepLevel mobilityNotes equipmentRequired assistanceRequired status score reviewDueAt lastReviewedAt answeredAt answers",
    )
    .lean();
  return new Map(records.map((record) => [String(record.residentId), record]));
};

const isOverdue = (resident, now = new Date()) =>
  Boolean(
    resident.isOut &&
      resident.expectedReturnAt &&
      new Date(resident.expectedReturnAt) < now,
  );

const toRow = (resident, peepRecord = null) => {
  const row = {
    _id: resident._id,
    name: resident.name,
    roomNumber: resident.roomNumber || "",
    photoUrl: resident.photoUrl || "",
    careLevel: resident.careLevel || null,
    admittedAt: resident.admittedAt || null,
    admissionStatus: resident.admissionStatus,
    branchId: resident.branchId,
    peep: toPeep(peepRecord),
    restriction: {
      active: Boolean(resident.restricted),
      reason: resident.restrictedReason || "",
      since: resident.restrictedAt || null,
    },
    out: {
      active: Boolean(resident.isOut),
      destination: resident.outDestination || "",
      note: resident.outNote || "",
      since: resident.outSince || null,
      expectedReturnAt: resident.expectedReturnAt || null,
      overdue: isOverdue(resident),
    },
  };
  const discharge = resident.discharge;
  if (
    resident.admissionStatus === AdmissionStatus.DISCHARGED &&
    discharge?.reason
  ) {
    row.discharge = {
      reason: discharge.reason,
      message: discharge.message || "",
      dischargedAt: discharge.dischargedAt,
      familyAccessEndsAt: discharge.familyAccessEndsAt,
      familiesNotified: discharge.familiesNotified || 0,
      visitsCancelled: discharge.visitsCancelled || 0,
      visitPassesCancelled: discharge.visitPassesCancelled || 0,
    };
  }
  return row;
};

const loadResident = async (residentId, organizationId) => {
  const [resident] = await Resident.aggregate([
    { $match: { _id: toId(residentId), organizationId: toId(organizationId) } },
  ]);
  return resident || null;
};

const requireManagedResident = async ({
  actor,
  organizationId,
  residentId,
}) => {
  const resident = await loadResident(residentId, organizationId);
  if (!resident) throw new AppError("resident_not_found", 404);
  const standing = await actorStanding(actor, organizationId);
  assertMayAccessResidents(standing, resident.branchId);
  return resident;
};

const requireAdmitted = (resident) => {
  if (resident.admissionStatus !== AdmissionStatus.ADMITTED) {
    throw new AppError("resident_not_admitted", 409);
  }
};

const readRow = async (resident) => {
  const fresh = await loadResident(resident._id, resident.organizationId);
  const peep = await loadPeepByResident([fresh]);
  return toRow(fresh, peep.get(String(fresh._id)));
};

const updateAndRead = async (resident, set) => {
  await Resident.updateOne({ _id: resident._id }, { $set: set });
  return readRow(resident);
};

const listManagerResidents = async ({
  actor,
  organizationId,
  branchId,
  tab,
  admissionStatus,
  keyword,
  page,
  limit,
  skip,
  sort,
  order,
}) => {
  const standing = await actorStanding(actor, organizationId);
  const scopedBranchId = scopeBranchFilter(standing, branchId);
  assertMayAccessResidents(standing, scopedBranchId);
  if (scopedBranchId) {
    await assertBranchInOrganization(scopedBranchId, organizationId);
  }

  const activeTab = parseTab(tab);
  const countMatch = {
    organizationId: toId(organizationId),
    admissionStatus: parseAdmission(admissionStatus),
  };
  if (scopedBranchId) countMatch.branchId = toId(scopedBranchId);
  const or = keywordOr(keyword, ["name", "roomNumber"], { trim: true });
  if (or) countMatch.$or = or;

  const match = { ...countMatch };
  if (activeTab === "restricted") match.restricted = true;
  if (activeTab === "out") match.isOut = true;

  const listingSort = parseListSort(sort, order);
  const { data, meta, result } = await paginateWithFacet({
    model: Resident,
    match,
    page,
    limit,
    skip,
    sort: listingSort.sort,
    afterMatchStages: listingSort.afterMatchStages,
    extraDataStages: [{ $project: { _roomFloor: 0, _roomSuffix: 0 } }],
    extraFacets: {
      allCount: [{ $match: countMatch }, { $count: "count" }],
      restrictedCount: [
        { $match: { ...countMatch, restricted: true } },
        { $count: "count" },
      ],
      outCount: [
        { $match: { ...countMatch, isOut: true } },
        { $count: "count" },
      ],
    },
  });

  const peepByResident = await loadPeepByResident(data);

  return {
    data: data.map((row) => toRow(row, peepByResident.get(String(row._id)))),
    meta: {
      ...meta,
      tabCounts: {
        all: facetCount(result.allCount),
        restricted: facetCount(result.restrictedCount),
        out: facetCount(result.outCount),
      },
    },
  };
};

const getManagerResident = async ({ actor, organizationId, residentId }) => {
  const resident = await requireManagedResident({
    actor,
    organizationId,
    residentId,
  });
  const peep = await loadPeepByResident([resident]);
  return toRow(resident, peep.get(String(resident._id)));
};

const setRestriction = async ({
  actor,
  organizationId,
  residentId,
  restricted,
  reason,
}) => {
  const resident = await requireManagedResident({
    actor,
    organizationId,
    residentId,
  });
  requireAdmitted(resident);
  const on = parseFlag(restricted, "invalid_restricted_flag");

  return updateAndRead(
    resident,
    on
      ? {
          restricted: true,
          restrictedReason: reason ? String(reason).trim() : "",
          restrictedAt: new Date(),
          restrictedByUserId: actor._id,
        }
      : {
          restricted: false,
          restrictedReason: "",
          restrictedAt: null,
          restrictedByUserId: null,
        },
  );
};

const setOut = async ({
  actor,
  organizationId,
  residentId,
  out,
  destination,
  note,
  expectedReturnAt,
}) => {
  const resident = await requireManagedResident({
    actor,
    organizationId,
    residentId,
  });
  requireAdmitted(resident);
  const on = parseFlag(out, "invalid_out_flag");

  return updateAndRead(
    resident,
    on
      ? {
          isOut: true,
          outDestination: destination ? String(destination).trim() : "",
          outNote: note ? String(note).trim() : "",
          outSince: new Date(),
          expectedReturnAt: parseDate(
            expectedReturnAt,
            "invalid_expected_return",
          ),
          outByUserId: actor._id,
          overdueAlertedAt: null,
        }
      : {
          isOut: false,
          outDestination: "",
          outNote: "",
          outSince: null,
          expectedReturnAt: null,
          outByUserId: null,
          overdueAlertedAt: null,
        },
  );
};

const deactivateResident = async ({
  actor,
  organizationId,
  residentId,
  reason,
  message,
}) => {
  const resident = await requireManagedResident({
    actor,
    organizationId,
    residentId,
  });
  const dischargeReason = parseDischargeReason(reason);
  const personalMessage = message ? String(message).trim() : "";

  const now = new Date();
  const receivers = personalMessage
    ? await familyOf({ organizationId, residentId: resident._id })
    : [];

  const moved = await Resident.updateOne(
    { _id: resident._id, admissionStatus: AdmissionStatus.ADMITTED },
    {
      $set: {
        admissionStatus: AdmissionStatus.DISCHARGED,
        isOut: false,
        outDestination: "",
        outNote: "",
        outSince: null,
        expectedReturnAt: null,
        outByUserId: null,
        overdueAlertedAt: null,
        discharge: {
          reason: dischargeReason,
          message: personalMessage,
          dischargedAt: now,
          dischargedByUserId: actor._id,
          familyAccessEndsAt: new Date(
            now.getTime() + FAMILY_ACCESS_DAYS * DAY_MS,
          ),
          familiesNotified: receivers.length,
          visitsCancelled: 0,
          visitPassesCancelled: 0,
        },
      },
    },
  );
  if (moved.modifiedCount !== 1) {
    throw new AppError("resident_not_admitted", 409);
  }
  await revokeResidentInvitations({
    residentId: resident._id,
    actorId: actor._id,
  });

  const cancelled = await FamilyVisit.updateMany(
    {
      residentId: resident._id,
      status: { $in: OPEN_VISIT_STATUSES },
      startAt: { $gte: now },
    },
    { $set: { status: FamilyVisitStatus.CANCELLED } },
  );
  const passes = await Invitation.updateMany(
    {
      residentId: resident._id,
      status: { $in: OPEN_PASS_STATUSES },
    },
    { $set: { status: InvitationStatus.CANCELLED } },
  );

  if (receivers.length) {
    await quietly(() =>
      notify({
        receivers,
        type: NotificationTypes.FAMILY_ACCESS,
        subjectId: actor._id,
        objectId: resident._id,
        objectType: "resident",
        title: `Update about ${resident.name}`,
        body: personalMessage,
      }),
    );
  }

  return updateAndRead(resident, {
    "discharge.visitsCancelled": cancelled.modifiedCount || 0,
    "discharge.visitPassesCancelled": passes.modifiedCount || 0,
    "discharge.familiesNotified": receivers.length,
  });
};

module.exports = {
  listResidents,
  getResident,
  listManagerResidents,
  getManagerResident,
  setRestriction,
  setOut,
  deactivateResident,
  createResident,
  updateResident,
  setVisitorPasscode,
  verifyVisitorPasscode,
  parseAdmissionStatus,
};
