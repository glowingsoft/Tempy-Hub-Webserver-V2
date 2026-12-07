const mongoose = require("mongoose");
const { PeepAuditLog } = require("@models/PeepAuditLog");
const { Resident } = require("@models/Resident");
const { User } = require("@models/UserModel");
const { AppError } = require("@services/_errors/AppError");
const { PeepAuditEntity, PeepAuditAction } = require("@models/domainEnums");
const { paginateWithFacet } = require("@utils/paginate");
const { actorStanding, scopeBranchFilter } = require("./floorPlanAccess");

const PEEP_FIELDS = [
  "peepLevel",
  "status",
  "zone",
  "consentStatus",
  "supportNeeds",
  "primaryRoute",
  "secondaryRoute",
  "equipmentRequired",
  "responsibleStaff",
  "mcaBestInterestNotes",
  "mobilityNotes",
  "assistanceRequired",
  "evacuationStrategy",
  "reviewDueAt",
  "lastReviewedAt",
  "score",
];

const sameValue = (left, right) =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

const dateOrNull = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const answersMap = (answers = []) =>
  Object.fromEntries(
    (answers || []).map((row) => [
      String(row.key || row.questionId || ""),
      {
        value: row.value ?? null,
        otherText: row.otherText || "",
      },
    ])
  );

const pushChange = (changes, field, from, to) => {
  if (sameValue(from, to)) return;
  changes.push({ field, from: from ?? null, to: to ?? null });
};

const peepChanges = (previous, current) => {
  const changes = [];
  const before = previous || {};
  const after = current || {};
  for (const field of PEEP_FIELDS) {
    const from =
      field.endsWith("At") ? dateOrNull(before[field]) : before[field] ?? null;
    const to =
      field.endsWith("At") ? dateOrNull(after[field]) : after[field] ?? null;
    pushChange(changes, field, from, to);
  }
  const fromAnswers = answersMap(before.answers);
  const toAnswers = answersMap(after.answers);
  const keys = new Set([...Object.keys(fromAnswers), ...Object.keys(toAnswers)]);
  for (const key of keys) {
    if (!key) continue;
    pushChange(changes, `answers.${key}`, fromAnswers[key] || null, toAnswers[key] || null);
  }
  return changes;
};

const pinChanges = (previous, current) => {
  const changes = [];
  const before = previous || {};
  const after = current || {};
  pushChange(
    changes,
    "floorPlanId",
    before.floorPlanId ? String(before.floorPlanId) : null,
    after.floorPlanId ? String(after.floorPlanId) : null
  );
  pushChange(changes, "x", before.x ?? null, after.x ?? null);
  pushChange(changes, "y", before.y ?? null, after.y ?? null);
  return changes;
};

const writePeepAudit = async ({
  organizationId,
  branchId,
  residentId,
  actorUserId,
  entity,
  action,
  entityId,
  changes,
  session,
}) => {
  if (!actorUserId || !residentId) return;
  if (action === PeepAuditAction.UPDATED && !(changes && changes.length)) return;
  const doc = {
    organizationId,
    branchId,
    residentId,
    actorUserId,
    entity,
    action,
    entityId: entityId || null,
    changes: changes || [],
  };
  if (session) {
    await PeepAuditLog.create([doc], { session });
    return;
  }
  await PeepAuditLog.create(doc);
};

const logPeepChange = async ({ previous, current, actorUserId, session }) => {
  if (!current) return;
  const action = previous ? PeepAuditAction.UPDATED : PeepAuditAction.CREATED;
  const changes = peepChanges(previous, current);
  await writePeepAudit({
    organizationId: current.organizationId,
    branchId: current.branchId,
    residentId: current.residentId,
    actorUserId,
    entity: PeepAuditEntity.PEEP,
    action,
    entityId: current._id,
    changes,
    session,
  });
};

const logPinChange = async ({ previous, current, actorUserId, action }) => {
  const row = current || previous;
  if (!row) return;
  const resolved =
    action ||
    (previous ? PeepAuditAction.UPDATED : PeepAuditAction.CREATED);
  const changes =
    resolved === PeepAuditAction.REMOVED
      ? pinChanges(previous, null)
      : pinChanges(previous, current);
  await writePeepAudit({
    organizationId: row.organizationId,
    branchId: row.branchId,
    residentId: row.residentId,
    actorUserId,
    entity: PeepAuditEntity.PIN,
    action: resolved,
    entityId: row._id,
    changes,
  });
};

const parseEntity = (value) => {
  if (value == null || value === "" || String(value).trim().toLowerCase() === "all") {
    return undefined;
  }
  const entity = String(value).trim().toLowerCase();
  if (!Object.values(PeepAuditEntity).includes(entity)) {
    throw new AppError("invalid_peep_audit_entity", 400);
  }
  return entity;
};

const listPeepHistory = async ({
  actor,
  organizationId,
  residentId,
  entity,
  page,
  limit,
  skip,
}) => {
  if (!residentId || !mongoose.Types.ObjectId.isValid(String(residentId))) {
    throw new AppError("invalid_id", 400);
  }
  const standing = await actorStanding(actor, organizationId);
  const resident = await Resident.findOne({
    _id: residentId,
    organizationId,
  })
    .select("branchId")
    .lean();
  if (!resident) throw new AppError("resident_not_found", 404);

  const scoped = scopeBranchFilter(standing, resident.branchId);
  if (scoped && String(scoped) !== String(resident.branchId)) {
    throw new AppError("outside_managed_branch", 403);
  }

  const match = {
    organizationId: new mongoose.Types.ObjectId(String(organizationId)),
    residentId: new mongoose.Types.ObjectId(String(residentId)),
  };
  const entityFilter = parseEntity(entity);
  if (entityFilter) match.entity = entityFilter;

  const { data, meta } = await paginateWithFacet({
    model: PeepAuditLog,
    match,
    page,
    limit,
    skip,
    sort: { createdAt: -1, _id: -1 },
    extraDataStages: [
      {
        $lookup: {
          from: User.collection.name,
          localField: "actorUserId",
          foreignField: "_id",
          as: "_actor",
          pipeline: [{ $project: { name: 1, profileIcon: 1 } }],
        },
      },
      {
        $addFields: {
          actor: {
            $let: {
              vars: { user: { $arrayElemAt: ["$_actor", 0] } },
              in: {
                $cond: [
                  { $ifNull: ["$$user._id", false] },
                  {
                    _id: "$$user._id",
                    name: "$$user.name",
                    photoUrl: "$$user.profileIcon",
                  },
                  null,
                ],
              },
            },
          },
        },
      },
      { $project: { _actor: 0, __v: 0 } },
    ],
  });

  return { data, meta };
};

module.exports = {
  logPeepChange,
  logPinChange,
  listPeepHistory,
  PeepAuditAction,
};
