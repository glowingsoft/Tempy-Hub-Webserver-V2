const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireRoles,
  requirePermission,
} = require("@middlewares/membershipMiddleware");
const {
  requireFamilyModule,
  scopeToOwnBranch,
  checkFamilyFilters,
} = require("@middlewares/familyMiddleware");
const {
  receivePhoto,
  receivePhotos,
} = require("@middlewares/familyPhotoMiddleware");
const {
  MANAGER_ROLES,
  TEAM_APPROVER_ROLES,
} = require("@adminServices/staff/staffAccess");
const {
  FAMILY_VIEW,
  FAMILY_MANAGE,
} = require("@adminServices/family/familyAccess");
const createRateLimiter = require("@utils/rateLimiter");
const controller = require("../controllers/familyManageController");
const staffController = require("../../admin/controllers/familyStaffController");
const invitationController = require("../../admin/controllers/familyInvitationController");

const messageLimiter = createRateLimiter("family-manage-messages", 15, 20);

const router = express.Router();

const photoLimiter = createRateLimiter("family-manage-photos", 15, 60);
const photoBatchLimiter = createRateLimiter(
  "family-manage-photo-batches",
  15,
  12,
);
const postLimiter = createRateLimiter("family-manage-posts", 15, 60);
const gazetteLimiter = createRateLimiter("family-manage-gazettes", 15, 60);
const inviteLimiter = createRateLimiter("family-manage-invites", 15, 30);
const sendLimiter = createRateLimiter("family-manage-newsletter-sends", 15, 20);

router.use(
  auth,
  requireMembership(),
  requireFamilyModule,
  scopeToOwnBranch,
  checkFamilyFilters,
);

const asManager = requireRoles(MANAGER_ROLES);
const asTeam = requireRoles(TEAM_APPROVER_ROLES);
const view = requirePermission(FAMILY_VIEW);
const manage = requirePermission(FAMILY_MANAGE);

router.get("/", asManager, view, controller.getHome);

router.get("/gazette", asManager, view, controller.getGazette);
router.get("/gazettes/:gazetteId", asManager, view, controller.getGazetteDetail);
router.post(
  "/gazette/generate",
  asManager,
  gazetteLimiter,
  manage,
  staffController.generateGazettes,
);
router.post(
  "/invitations",
  asManager,
  inviteLimiter,
  manage,
  invitationController.inviteFamilyMember,
);

router.get("/uploads", asManager, view, staffController.listUploads);
router.get("/join-requests", asManager, view, staffController.listJoinRequests);

router.get("/message", asTeam, view, controller.getPrivateMessage);
router.post(
  "/message",
  asTeam,
  messageLimiter,
  manage,
  controller.sendPrivateMessage
);

router.get("/posts/taggable-residents", asManager, view, controller.listTagOptions);
router.post(
  "/posts/media/batch",
  asManager,
  photoBatchLimiter,
  manage,
  receivePhotos,
  staffController.uploadPostPhotos,
);
router.post(
  "/posts/media",
  asManager,
  photoLimiter,
  manage,
  receivePhoto,
  staffController.uploadPostPhoto,
);
router.get("/posts", asManager, view, staffController.listPosts);
router.post("/posts", asManager, postLimiter, manage, controller.createPost);
router.put("/posts/:id/reports", asManager, manage, staffController.updatePostReports);
router.put("/posts/:id", asManager, manage, staffController.updatePost);
router.delete("/posts/:id", asManager, manage, staffController.removePost);

router.get("/newsletter", asManager, view, controller.getNewsletterScreen);
router.post("/newsletters", asManager, manage, controller.createNewsletter);
router.get(
  "/newsletters/:newsletterId/pdf",
  asManager,
  view,
  controller.getNewsletterPdf,
);
router.put(
  "/newsletters/:id/delivery",
  asManager,
  sendLimiter,
  manage,
  staffController.updateNewsletterDelivery,
);
router.get("/newsletters/:id/wall-posts", asManager, view, controller.listAddablePosts);
router.post("/newsletters/:id/stories", asManager, manage, controller.addStory);
router.get("/newsletters/:id/stories/:storyId", asManager, view, controller.getStory);
router.put("/newsletters/:id/stories/:storyId", asManager, manage, controller.updateStory);
router.delete(
  "/newsletters/:id/stories/:storyId",
  asManager,
  manage,
  controller.removeStory,
);

module.exports = router;
