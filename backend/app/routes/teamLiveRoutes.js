const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireRoles,
  requireModule,
  requirePermission,
} = require("@middlewares/membershipMiddleware");
const { ModuleSlug } = require("@models/domainEnums");
const { TEAM_APPROVER_ROLES } = require("@adminServices/staff/staffAccess");
const { ROTA_VIEW } = require("@adminServices/rota/shiftAccess");
const {
  getTeamLive,
  getTeamLiveActivity,
  getTeamRota,
} = require("../controllers/teamLiveController");

const router = express.Router();

router.use(auth, requireMembership(), requireRoles(TEAM_APPROVER_ROLES));

router.get("/activity", getTeamLiveActivity);
router.get(
  "/rota",
  requireModule(ModuleSlug.ROTA_SCHEDULING),
  requirePermission(ROTA_VIEW),
  getTeamRota
);
router.get("/", getTeamLive);

module.exports = router;
