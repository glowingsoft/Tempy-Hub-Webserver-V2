const mongoose = require("mongoose");
const { PeepQuestion } = require("@models/PeepQuestion");
const { PeepRecord } = require("@models/PeepRecord");
const { AppError } = require("@services/_errors/AppError");
const {
  PeepQuestionType,
  PeepQuestionSource,
  PeepRecordStatus,
  CareLevel,
  MembershipRole,
} = require("@models/domainEnums");
const { actorStanding } = require("./floorPlanAccess");
const { SYSTEM_QUESTIONS, SYSTEM_KEYS } = require("./peepSystemQuestions");

const MAX_QUESTIONS = 40;
const QUESTION_TYPES = new Set(Object.values(PeepQuestionType));
const MANAGE_ROLES = new Set([
  MembershipRole.SUPER_ADMIN,
  MembershipRole.OWNER,
  MembershipRole.SITE_MANAGER,
]);

const toOid = (value, key = "invalid_id") => {
  if (!value || !mongoose.Types.ObjectId.isValid(String(value))) {
    throw new AppError(key, 400);
  }
  return new mongoose.Types.ObjectId(String(value));
};

const slugKey = (value, index) => {
  const raw = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return raw || `question_${index + 1}`;
};

const shapeQuestion = (row) => ({
  _id: row._id,
  key: row.key,
  prompt: row.prompt,
  type: row.type,
  options: row.options || [],
  required: Boolean(row.required),
  sortOrder: row.sortOrder,
  active: row.active !== false,
  allowOther: Boolean(row.allowOther),
  source: row.source,
});

const assertMayManageQuestions = (standing) => {
  if (!MANAGE_ROLES.has(standing.role)) {
    throw new AppError("insufficient_role", 403);
  }
};

const parseQuestionType = (value) => {
  if (!QUESTION_TYPES.has(value)) {
    throw new AppError("invalid_peep_question_type", 400);
  }
  return value;
};

const parseOptions = (type, options) => {
  if (type === PeepQuestionType.TEXT) return [];
  if (!Array.isArray(options) || !options.length) {
    throw new AppError("peep_question_options_required", 400);
  }
  const used = new Set();
  return options.map((item, index) => {
    const source = item && typeof item === "object" ? item : { label: item };
    const label = String(source.label || "").trim();
    if (!label) throw new AppError("peep_question_option_required", 400);
    const key = slugKey(source.key || label, index);
    if (used.has(key)) throw new AppError("peep_question_option_key_taken", 409);
    used.add(key);
    const score = Number(source.score);
    return {
      key,
      label,
      score: Number.isFinite(score) ? score : 0,
      exclusive: Boolean(source.exclusive),
    };
  });
};

const readyOrgs = new Set();

const ensureQuestions = async (organizationId) => {
  const orgId = toOid(organizationId, "invalid_organization_id");
  const cacheKey = String(orgId);
  if (readyOrgs.has(cacheKey)) return orgId;

  const existing = await PeepQuestion.countDocuments({ organizationId: orgId });
  if (!existing) {
    try {
      await PeepQuestion.insertMany(
        SYSTEM_QUESTIONS.map((row) => ({
          ...row,
          organizationId: orgId,
          source: PeepQuestionSource.SYSTEM,
          active: true,
          allowOther: Boolean(row.allowOther),
        }))
      );
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  readyOrgs.add(cacheKey);
  return orgId;
};

const listPeepQuestions = async ({
  actor,
  organizationId,
  includeInactive,
}) => {
  await actorStanding(actor, organizationId);
  const orgId = await ensureQuestions(organizationId);
  const match = { organizationId: orgId };
  if (!includeInactive) match.active = true;
  const rows = await PeepQuestion.find(match)
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  return rows.map(shapeQuestion);
};

const fieldsFromInput = (item, index, { existingKey } = {}) => {
  const prompt = String(item.prompt || "").trim();
  if (!prompt) throw new AppError("peep_question_prompt_required", 400);
  const type = parseQuestionType(item.type);
  const key = item.key ? String(item.key).trim() : existingKey || slugKey(prompt, index);
  if (!key) throw new AppError("peep_question_key_required", 400);
  return {
    key,
    prompt,
    type,
    options: parseOptions(type, item.options),
    required: Boolean(item.required),
    sortOrder: item.sortOrder == null ? index + 1 : Number(item.sortOrder) || index + 1,
    active: item.active !== false,
    allowOther: Boolean(item.allowOther),
  };
};

const savePeepQuestions = async ({ actor, organizationId, questions }) => {
  const standing = await actorStanding(actor, organizationId);
  assertMayManageQuestions(standing);
  const orgId = await ensureQuestions(organizationId);
  if (!Array.isArray(questions) || !questions.length) {
    throw new AppError("peep_questions_required", 400);
  }
  if (questions.length > MAX_QUESTIONS) {
    throw new AppError("peep_questions_limit", 400);
  }

  const existing = await PeepQuestion.find({ organizationId: orgId });
  const byId = new Map(existing.map((row) => [String(row._id), row]));
  const byKey = new Map(existing.map((row) => [row.key, row]));
  const keepIds = new Set();
  const usedKeys = new Set();
  const ops = [];

  for (let index = 0; index < questions.length; index += 1) {
    const item = questions[index] || {};
    let row = item._id ? byId.get(String(item._id)) : null;
    if (!row && item.key) row = byKey.get(String(item.key));
    const fields = fieldsFromInput(item, index, { existingKey: row?.key });

    if (row) {
      if (row.source === PeepQuestionSource.SYSTEM) {
        if (SYSTEM_KEYS.has(fields.key) === false && fields.key !== row.key) {
          throw new AppError("peep_question_key_reserved", 400);
        }
        fields.key = row.key;
        fields.source = PeepQuestionSource.SYSTEM;
      } else if (SYSTEM_KEYS.has(fields.key) && fields.key !== row.key) {
        throw new AppError("peep_question_key_reserved", 400);
      }
      if (usedKeys.has(fields.key)) throw new AppError("peep_question_key_taken", 409);
      usedKeys.add(fields.key);
      keepIds.add(String(row._id));
      ops.push({
        updateOne: {
          filter: { _id: row._id, organizationId: orgId },
          update: { $set: fields },
        },
      });
      continue;
    }

    if (SYSTEM_KEYS.has(fields.key) || usedKeys.has(fields.key) || byKey.has(fields.key)) {
      throw new AppError("peep_question_key_taken", 409);
    }
    usedKeys.add(fields.key);
    ops.push({
      insertOne: {
        document: {
          ...fields,
          organizationId: orgId,
          source: PeepQuestionSource.CUSTOM,
        },
      },
    });
  }

  const extras = existing.filter((row) => !keepIds.has(String(row._id)));
  const extraIds = extras
    .filter((row) => row.source !== PeepQuestionSource.SYSTEM)
    .map((row) => row._id);
  const inUse = extraIds.length
    ? new Set(
        (
          await PeepRecord.distinct("answers.questionId", {
            organizationId: orgId,
            "answers.questionId": { $in: extraIds },
          })
        ).map(String)
      )
    : new Set();

  for (const row of extras) {
    if (row.source === PeepQuestionSource.SYSTEM || inUse.has(String(row._id))) {
      ops.push({
        updateOne: {
          filter: { _id: row._id },
          update: { $set: { active: false } },
        },
      });
    } else {
      ops.push({ deleteOne: { filter: { _id: row._id } } });
    }
  }

  if (ops.length) await PeepQuestion.bulkWrite(ops);

  const rows = await PeepQuestion.find({ organizationId: orgId })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  return rows.map(shapeQuestion);
};

const createPeepQuestion = async ({ actor, organizationId, ...input }) => {
  const standing = await actorStanding(actor, organizationId);
  assertMayManageQuestions(standing);
  const orgId = await ensureQuestions(organizationId);
  const count = await PeepQuestion.countDocuments({ organizationId: orgId });
  if (count >= MAX_QUESTIONS) throw new AppError("peep_questions_limit", 400);

  const fields = fieldsFromInput(input, count);
  if (SYSTEM_KEYS.has(fields.key)) throw new AppError("peep_question_key_reserved", 400);
  try {
    const created = await PeepQuestion.create({
      ...fields,
      organizationId: orgId,
      source: PeepQuestionSource.CUSTOM,
    });
    return shapeQuestion(created.toObject());
  } catch (error) {
    if (error?.code === 11000) throw new AppError("peep_question_key_taken", 409);
    throw error;
  }
};

const updatePeepQuestion = async ({
  actor,
  organizationId,
  questionId,
  ...input
}) => {
  const standing = await actorStanding(actor, organizationId);
  assertMayManageQuestions(standing);
  const orgId = await ensureQuestions(organizationId);
  const row = await PeepQuestion.findOne({
    _id: toOid(questionId, "invalid_peep_question_id"),
    organizationId: orgId,
  });
  if (!row) throw new AppError("peep_question_not_found", 404);

  const fields = fieldsFromInput({ ...row.toObject(), ...input }, row.sortOrder, {
    existingKey: row.key,
  });
  if (row.source === PeepQuestionSource.SYSTEM) {
    fields.key = row.key;
  } else if (SYSTEM_KEYS.has(fields.key) && fields.key !== row.key) {
    throw new AppError("peep_question_key_reserved", 400);
  }
  Object.assign(row, fields);
  try {
    await row.save();
  } catch (error) {
    if (error?.code === 11000) throw new AppError("peep_question_key_taken", 409);
    throw error;
  }
  return shapeQuestion(row.toObject());
};

const deletePeepQuestion = async ({ actor, organizationId, questionId }) => {
  const standing = await actorStanding(actor, organizationId);
  assertMayManageQuestions(standing);
  const orgId = await ensureQuestions(organizationId);
  const row = await PeepQuestion.findOne({
    _id: toOid(questionId, "invalid_peep_question_id"),
    organizationId: orgId,
  });
  if (!row) throw new AppError("peep_question_not_found", 404);

  const inUse = await PeepRecord.exists({
    organizationId: orgId,
    "answers.questionId": row._id,
  });
  if (row.source === PeepQuestionSource.SYSTEM || inUse) {
    row.active = false;
    await row.save();
    return shapeQuestion(row.toObject());
  }
  await row.deleteOne();
  return { _id: row._id, deleted: true };
};

const selectedKeys = (value) => {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return [String(value).trim()].filter(Boolean);
};

const answerScore = (question, keys) => {
  if (!keys.length) return 0;
  const scores = new Map(
    (question.options || []).map((option) => [option.key, option.score || 0])
  );
  return keys.reduce((sum, key) => sum + (scores.get(key) || 0), 0);
};

const peepLevelFromScore = (score) => {
  if (score >= 3) return CareLevel.HIGH;
  if (score === 2) return CareLevel.MEDIUM;
  if (score >= 1) return CareLevel.LOW;
  return null;
};

const parsePeepRecordStatus = (value) => {
  if (value == null || value === "") return undefined;
  const status = String(value).trim();
  if (!Object.values(PeepRecordStatus).includes(status)) {
    throw new AppError("invalid_peep_record_status", 400);
  }
  return status;
};

const buildPeepAnswers = async ({
  organizationId,
  answers,
  actorId,
  existingAnswers = [],
  requireAll = false,
}) => {
  if (!Array.isArray(answers)) throw new AppError("peep_answers_required", 400);
  const orgId = await ensureQuestions(organizationId);
  const questions = await PeepQuestion.find({
    organizationId: orgId,
    active: true,
  }).lean();
  const byId = new Map(questions.map((row) => [String(row._id), row]));
  const previous = new Map(
    (existingAnswers || []).map((row) => [String(row.questionId), row])
  );
  const now = new Date();
  const given = new Map();
  const built = [];
  let score = 0;

  for (const item of answers) {
    const question = byId.get(String(item.questionId || ""));
    if (!question) throw new AppError("peep_question_not_found", 400);
    const keys =
      question.type === PeepQuestionType.TEXT
        ? []
        : selectedKeys(item.value);
    if (question.type === PeepQuestionType.SINGLE_SELECT && keys.length > 1) {
      throw new AppError("peep_answer_single_select", 400);
    }
    const optionKeys = new Set((question.options || []).map((option) => option.key));
    if (question.type !== PeepQuestionType.TEXT) {
      for (const key of keys) {
        if (!optionKeys.has(key)) throw new AppError("peep_answer_option_invalid", 400);
      }
    }
    const value =
      question.type === PeepQuestionType.TEXT
        ? item.value == null
          ? ""
          : String(item.value)
        : question.type === PeepQuestionType.MULTI_SELECT
          ? keys
          : keys[0] || "";
    const empty =
      question.type === PeepQuestionType.TEXT
        ? !String(value).trim()
        : !keys.length;
    if (requireAll && question.required && empty) {
      throw new AppError("peep_answer_required", 400);
    }
    const itemScore = answerScore(question, keys);
    score += itemScore;
    const prev = previous.get(String(question._id));
    const changed = JSON.stringify(prev?.value ?? null) !== JSON.stringify(value);
    built.push({
      questionId: question._id,
      key: question.key,
      prompt: question.prompt,
      type: question.type,
      value,
      otherText: String(item.otherText || "").trim(),
      score: itemScore,
      answeredByUserId: changed || !prev?.answeredByUserId ? actorId : prev.answeredByUserId,
      answeredAt: changed || !prev?.answeredAt ? now : prev.answeredAt,
    });
    given.set(String(question._id), true);
  }

  if (requireAll) {
    for (const question of questions) {
      if (question.required && !given.has(String(question._id))) {
        throw new AppError("peep_answer_required", 400);
      }
    }
  }

  return {
    answers: built,
    score,
    peepLevel: peepLevelFromScore(score),
  };
};

module.exports = {
  listPeepQuestions,
  savePeepQuestions,
  createPeepQuestion,
  updatePeepQuestion,
  deletePeepQuestion,
  buildPeepAnswers,
  parsePeepRecordStatus,
};
