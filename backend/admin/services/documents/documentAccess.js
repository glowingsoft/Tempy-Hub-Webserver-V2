const {
  permissionKey,
  PermissionVerb,
} = require("@adminServices/organizations/permissionCatalogue");
const { ModuleSlug } = require("@models/domainEnums");
const {
  actorStanding,
  assertMayManageStaff,
  assertMayAssignDocumentSignatures,
  assertBranchInOrganization,
  scopeBranchFilter,
  duplicateKey,
} = require("@adminServices/staff/staffAccess");

const DOCUMENTS_VIEW = permissionKey(
  ModuleSlug.DOCUMENTS_ESIGN,
  PermissionVerb.VIEW
);
const DOCUMENTS_MANAGE = permissionKey(
  ModuleSlug.DOCUMENTS_ESIGN,
  PermissionVerb.MANAGE
);

module.exports = {
  DOCUMENTS_VIEW,
  DOCUMENTS_MANAGE,
  actorStanding,
  assertMayManageStaff,
  assertMayAssignDocumentSignatures,
  assertBranchInOrganization,
  scopeBranchFilter,
  duplicateKey,
};
