const {
  sendResponse,
  validateParams,
  parsePaginationParams,
} = require("@utils/responseUtil");
const evidenceRequestService = require("@adminServices/requirements/evidenceRequestService");
const { handleServiceError } = require("@services/_errors/handleServiceError");

const listEvidenceRequests = async (req, res) => {
  try {
    const { page, limit, skip } = parsePaginationParams(req);
    const { data, meta } = await evidenceRequestService.listEvidenceRequests({
      actor: req.user,
      organizationId: req.orgId,
      staffId: req.query.staffId,
      assignmentId: req.query.assignmentId,
      status: req.query.status,
      page,
      limit,
      skip,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "data_fetched_successfully",
      data,
      meta,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const getEvidenceRequest = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["evidenceRequestId"] })) return;
  try {
    const data = await evidenceRequestService.getEvidenceRequest({
      actor: req.user,
      organizationId: req.orgId,
      evidenceRequestId: req.params.evidenceRequestId,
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

const acceptEvidence = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["evidenceRequestId"] })) return;
  try {
    const data = await evidenceRequestService.acceptEvidence({
      actor: req.user,
      organizationId: req.orgId,
      evidenceRequestId: req.params.evidenceRequestId,
      completedAt: req.body?.completedAt,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "evidence_accepted",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

const sendBackEvidence = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["evidenceRequestId"] })) return;
  try {
    const data = await evidenceRequestService.sendBackEvidence({
      actor: req.user,
      organizationId: req.orgId,
      evidenceRequestId: req.params.evidenceRequestId,
      notes: req.body?.notes,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey: "evidence_sent_back",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

module.exports = {
  listEvidenceRequests,
  getEvidenceRequest,
  acceptEvidence,
  sendBackEvidence,
};
