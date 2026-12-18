const express = require("express");
const auth = require("@middlewares/authMiddleware");
const {
  requireMembership,
  requireModule,
  requireRoles,
  requirePermission,
} = require("@middlewares/membershipMiddleware");
const { ModuleSlug, MembershipRole } = require("@models/domainEnums");
const createRateLimiter = require("@utils/rateLimiter");
const documentController = require("../controllers/documentController");
const { receiveDocuments } = require("@middlewares/documentUploadMiddleware");
const {
  DOCUMENTS_VIEW,
  DOCUMENTS_MANAGE,
} = require("@adminServices/documents/documentAccess");

const router = express.Router();

router.get(
  "/shared/:token",
  createRateLimiter("shared-documents", 15, 60),
  documentController.openSharedDocument,
);

router.use(
  auth,
  requireMembership(),
  requireModule(ModuleSlug.DOCUMENTS_ESIGN)
);

const MANAGERS = [
  MembershipRole.SUPER_ADMIN,
  MembershipRole.OWNER,
  MembershipRole.SITE_MANAGER,
];
const asManager = requireRoles(MANAGERS);
// Line managers upload to their own site, with documentsEsign.manage granted.
const asUploader = requireRoles([...MANAGERS, MembershipRole.LINE_MANAGER]);
const asAssigner = asUploader;

router.get("/library", asManager, requirePermission(DOCUMENTS_VIEW), documentController.listLibrary);
router.post("/bulk-upload", asUploader, requirePermission(DOCUMENTS_MANAGE), receiveDocuments, documentController.bulkUpload);
router.get("/:documentId/signature-request", asAssigner, requirePermission(DOCUMENTS_MANAGE), documentController.getSignatureRequest);
router.post("/:documentId/signature-request", asAssigner, requirePermission(DOCUMENTS_MANAGE), documentController.sendForSignature);
router.delete("/:documentId", asUploader, requirePermission(DOCUMENTS_MANAGE), documentController.deleteDocument);
router.get("/visitor-library", asUploader, requirePermission(DOCUMENTS_VIEW), documentController.listVisitorDocuments);
router.post("/qr-code", asUploader, requirePermission(DOCUMENTS_MANAGE), documentController.createQrCode);
router.post("/:documentId/qr-link/regenerate", asUploader, requirePermission(DOCUMENTS_MANAGE), documentController.regenerateQrLink);
router.delete("/:documentId/qr-link", asUploader, requirePermission(DOCUMENTS_MANAGE), documentController.revokeQrLink);

router.get("/", requirePermission(DOCUMENTS_VIEW), documentController.listDocuments);
router.post(
  "/:documentId/sign",
  requirePermission(DOCUMENTS_VIEW),
  documentController.signDocument
);
router.post(
  "/:documentId/acknowledge",
  requirePermission(DOCUMENTS_VIEW),
  documentController.acknowledgeDocument
);
router.get(
  "/:documentId",
  requirePermission(DOCUMENTS_VIEW),
  documentController.getDocument
);

module.exports = router;
