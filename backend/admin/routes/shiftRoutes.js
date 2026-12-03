const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireRoles,
  requireModule,
  requirePermission,
} = require("@middlewares/membershipMiddleware");
const { ModuleSlug } = require("@models/domainEnums");
const shiftController = require("../controllers/shiftController");
const {
  ROTA_MANAGE,
  TEAM_APPROVER_ROLES,
} = require("@adminServices/rota/shiftAccess");

const router = express.Router();

router.use(
  auth,
  requireMembership(),
  requireModule(ModuleSlug.ROTA_SCHEDULING)
);

router.get("/:shiftId", shiftController.getShift);
router.patch(
  "/:shiftId",
  requireRoles(TEAM_APPROVER_ROLES),
  requirePermission(ROTA_MANAGE),
  shiftController.updateShift
);

module.exports = router;
