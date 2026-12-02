const express = require("express");
const auth = require("@middlewares/authMiddleware");
const { requireMembership, requireModule } = require("@middlewares/membershipMiddleware");
const { ModuleSlug } = require("@models/domainEnums");
const evidenceRequestController = require("../controllers/evidenceRequestController");

const router = express.Router();

router.use(
  auth,
  requireMembership(),
  requireModule(ModuleSlug.COMPETENCY_SUPERVISION_APPRAISAL)
);

router.get("/:assignmentId/evidence", evidenceRequestController.getMyEvidence);
router.post("/:assignmentId/evidence", evidenceRequestController.submitEvidence);

module.exports = router;
