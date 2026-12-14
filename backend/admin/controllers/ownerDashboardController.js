const { respond } = require("@utils/controllerResponse");
const { parsePaginationParams } = require("@utils/responseUtil");
const ownerDashboardService = require("@adminServices/dashboard/ownerDashboardService");
const ownerComplianceTrackerService = require("@adminServices/dashboard/ownerComplianceTrackerService");

const getDashboard = respond((req) =>
  ownerDashboardService.getOwnerDashboard({
    organizationId: req.orgId,
    branchId: req.query.branchId,
    period: req.query.period,
  }),
);

const getComplianceTrackers = respond(
  (req) => {
    const { page, limit, skip } = parsePaginationParams(req);
    return ownerComplianceTrackerService.getComplianceTrackers({
      organizationId: req.orgId,
      branchId: req.query.branchId,
      departmentId: req.query.departmentId,
      keyword: req.query.keyword,
      tracker: req.query.tracker,
      period: req.query.period,
      page,
      limit,
      skip,
    });
  },
  { paged: true },
);

module.exports = { getDashboard, getComplianceTrackers };
