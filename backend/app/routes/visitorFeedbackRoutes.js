const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireRoles,
} = require("@middlewares/membershipMiddleware");
const {
  VISITOR_SURVEY_VIEW_ROLES,
  VISITOR_SURVEY_SETTINGS_ROLES,
} = require("@adminServices/visitors/visitorAccess");
const controller = require("../controllers/visitorFeedbackController");

const router = express.Router();

router.use(auth, requireMembership());

router.get("/", requireRoles(VISITOR_SURVEY_VIEW_ROLES), controller.getScreen);
router.put(
  "/settings",
  requireRoles(VISITOR_SURVEY_SETTINGS_ROLES),
  controller.saveSettings
);

module.exports = router;
