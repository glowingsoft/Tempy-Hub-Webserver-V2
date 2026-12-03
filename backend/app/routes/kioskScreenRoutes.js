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
const { ATTENDANCE_VIEW } = require("@adminServices/attendance/attendanceAccess");
const { listKiosks } = require("../controllers/kioskScreenController");

const router = express.Router();

router.get(
  "/",
  auth,
  requireMembership(),
  requireModule(ModuleSlug.SIGN_IN_ATTENDANCE),
  requireRoles(TEAM_APPROVER_ROLES),
  requirePermission(ATTENDANCE_VIEW),
  listKiosks,
);

module.exports = router;
