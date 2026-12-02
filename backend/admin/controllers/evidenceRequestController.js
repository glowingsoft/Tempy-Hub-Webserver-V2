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

const reviewEvidence = async (req, res) => {
  if (!validateParams(req, res, { objectIdFields: ["evidenceRequestId"] })) return;
  try {
    const decision = String(req.body?.decision || "").trim();
    const data = await evidenceRequestService.reviewEvidence({
      actor: req.user,
      organizationId: req.orgId,
      evidenceRequestId: req.params.evidenceRequestId,
      decision,
      notes: req.body?.notes,
    });
    return sendResponse({
      res,
      statusCode: 200,
      translationKey:
        decision === "sendBack" ? "evidence_sent_back" : "evidence_accepted",
      data,
    });
  } catch (error) {
    return handleServiceError(res, error, "some_thing_went_wrong");
  }
};

module.exports = {
  listEvidenceRequests,
  getEvidenceRequest,
  reviewEvidence,
};
