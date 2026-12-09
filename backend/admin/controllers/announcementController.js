const { parsePaginationParams } = require("@utils/responseUtil");
const { respond } = require("@utils/controllerResponse");
const announcementService = require("@adminServices/staff/announcementService");

const scope = (req) => ({ actor: req.user, organizationId: req.orgId });

const listAnnouncements = respond(
  (req) =>
    announcementService.listAnnouncements({
      ...scope(req),
      branchId: req.query.branchId,
      keyword: req.query.keyword,
      ...parsePaginationParams(req),
    }),
  { paged: true },
);

const createAnnouncement = respond(
  (req) =>
    announcementService.createAnnouncement({
      ...scope(req),
      branchId: req.body.branchId,
      subject: req.body.subject,
      description: req.body.description,
      category: req.body.category,
      departmentIds: req.body.departmentIds,
      audience: req.body.audience,
    }),
  { statusCode: 201, translationKey: "announcement_created" },
);

const getAnnouncement = respond((req) =>
  announcementService.getAnnouncement({
    ...scope(req),
    announcementId: req.params.announcementId,
  }),
);

const remindAnnouncement = respond(
  (req) =>
    announcementService.remindAnnouncement({
      ...scope(req),
      announcementId: req.params.announcementId,
    }),
  { translationKey: "announcement_reminded" },
);

module.exports = {
  listAnnouncements,
  createAnnouncement,
  getAnnouncement,
  remindAnnouncement,
};
