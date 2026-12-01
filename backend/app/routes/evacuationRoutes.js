const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireModule,
  requireRoles,
  requirePermission,
} = require("@middlewares/membershipMiddleware");
const {
  ModuleSlug,
  MembershipRole,
  AuthAudience,
} = require("@models/domainEnums");
const { requireResidentAccess } = require("@middlewares/residentMiddleware");
const evacuationController = require("../controllers/evacuationController");
const adminEvacuationController = require("../../admin/controllers/evacuationController");
const {
  EVAC_VIEW,
  EVAC_MANAGE,
} = require("@adminServices/evacuation/evacuationAccess");

const router = express.Router();

const residentsOnly = (req, res, next) =>
  req.audience === AuthAudience.RESIDENT ? next() : next("route");

router.post(
  "/me/check",
  auth,
  residentsOnly,
  requireResidentAccess,
  evacuationController.markResident,
);

router.use(
  auth,
  requireMembership(),
  requireModule(ModuleSlug.FIRE_DRILL_EVACUATION)
);

router.get("/active", evacuationController.getActiveEvacuation);
router.get("/me/drills", evacuationController.myDrills);
router.post("/me/check", evacuationController.markMyself);

const SITE_MANAGERS = [
  MembershipRole.SUPER_ADMIN,
  MembershipRole.OWNER,
  MembershipRole.SITE_MANAGER,
];
// Site managers plus line managers (who are scoped to their own team in the service).
const SITE_TEAM = [...SITE_MANAGERS, MembershipRole.LINE_MANAGER];

const ownSite = (req, res, next) => {
  const role = req.membership?.role;
  const own =
    (role === MembershipRole.SITE_MANAGER ||
      role === MembershipRole.LINE_MANAGER) &&
    req.membership.branchId;
  if (own && !req.body?.branchId) req.body = { ...req.body, branchId: String(own) };
  next();
};

router.get(
  "/",
  requireRoles(SITE_TEAM),
  requirePermission(EVAC_VIEW),
  evacuationController.getFireDrills
);
router.post(
  "/",
  requireRoles(SITE_TEAM),
  ownSite,
  evacuationController.raiseEvacuation
);
router.post(
  "/log",
  requireRoles(SITE_TEAM),
  requirePermission(EVAC_MANAGE),
  evacuationController.logDrill
);
// Drill in progress (line manager): their team's roll call and Mark safe on their behalf.
const asLineManager = requireRoles([MembershipRole.LINE_MANAGER]);
router.get(
  "/:evacuationEventId/team",
  asLineManager,
  requirePermission(EVAC_VIEW),
  evacuationController.listTeamRollcall
);
router.post(
  "/:evacuationEventId/team/:staffId/safe",
  asLineManager,
  requirePermission(EVAC_MANAGE),
  evacuationController.markTeamMemberSafe
);
router.post(
  "/:evacuationEventId/checks",
  requireRoles(SITE_MANAGERS),
  requirePermission(EVAC_MANAGE),
  adminEvacuationController.upsertEvacCheck
);
router.post(
  "/:evacuationEventId/close",
  requireRoles(SITE_TEAM),
  adminEvacuationController.closeEvacuation
);

router.post(
  "/:evacuationEventId/alert-families",
  requireRoles(SITE_MANAGERS),
  evacuationController.alertFamilies
);
router.post(
  "/:evacuationEventId/update-families",
  requireRoles(SITE_MANAGERS),
  evacuationController.updateFamilies
);
router.post(
  "/:evacuationEventId/all-clear",
  requireRoles(SITE_MANAGERS),
  evacuationController.allClearFamilies
);

module.exports = router;
