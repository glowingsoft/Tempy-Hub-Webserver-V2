const { sendResponse, validateParams } = require("@utils/responseUtil");
const evidenceRequestService = require("@adminServices/requirements/evidenceRequestService");
const { handleServiceError } = require("@services/_errors/handleServiceError");

const submitEvidence = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["assignmentId"] })) return;
  try {
    const data = await evidenceRequestService.submitEvidence({
      actor: req.user,
      organizationId: req.orgId,
      assignmentId: req.params.assignmentId,
      notes: req.body?.notes,
      documents: req.body?.documents,
    });
    return sendResponse({
      res,
      statusCode: 201,
      translationKey: "evidence_submitted",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const getMyEvidence = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["assignmentId"] })) return;
  try {
    const data = await evidenceRequestService.getMyEvidence({
      actor: req.user,
      organizationId: req.orgId,
      assignmentId: req.params.assignmentId,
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

module.exports = { submitEvidence, getMyEvidence };
