const { sendResponse, validateParams } = require("@utils/responseUtil");
const peepQuestionService = require("@adminServices/peep/peepQuestionService");
const { handleServiceError } = require("@services/_errors/handleServiceError");

const listPeepQuestions = async (req, res) => {
  try {
    const data = await peepQuestionService.listPeepQuestions({
      actor: req.user,
      organizationId: req.orgId,
      includeInactive: req.query.includeInactive === "true",
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "data_fetched_successfully",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const savePeepQuestions = async (req, res) => {
  try {
    const data = await peepQuestionService.savePeepQuestions({
      actor: req.user,
      organizationId: req.orgId,
      questions: req.body.questions,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "peep_questions_updated",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const createPeepQuestion = async (req, res) => {
  try {
    const data = await peepQuestionService.createPeepQuestion({
      actor: req.user,
      organizationId: req.orgId,
      key: req.body.key,
      prompt: req.body.prompt,
      type: req.body.type,
      options: req.body.options,
      required: req.body.required,
      sortOrder: req.body.sortOrder,
      active: req.body.active,
      allowOther: req.body.allowOther,
    });
    return sendResponse({
      res,
      statusCode: 201,
      translationKey: "peep_question_created",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const updatePeepQuestion = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["questionId"] })) return;
  try {
    const data = await peepQuestionService.updatePeepQuestion({
      actor: req.user,
      organizationId: req.orgId,
      questionId: req.params.questionId,
      key: req.body.key,
      prompt: req.body.prompt,
      type: req.body.type,
      options: req.body.options,
      required: req.body.required,
      sortOrder: req.body.sortOrder,
      active: req.body.active,
      allowOther: req.body.allowOther,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "peep_question_updated",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const deletePeepQuestion = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["questionId"] })) return;
  try {
    const data = await peepQuestionService.deletePeepQuestion({
      actor: req.user,
      organizationId: req.orgId,
      questionId: req.params.questionId,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "peep_question_deleted",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

module.exports = {
  listPeepQuestions,
  savePeepQuestions,
  createPeepQuestion,
  updatePeepQuestion,
  deletePeepQuestion,
};
