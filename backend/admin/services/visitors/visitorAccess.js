const {
  permissionKey,
  PermissionVerb,
} = require("@adminServices/organizations/permissionCatalogue");
const { ModuleSlug, MembershipRole } = require("@models/domainEnums");
const {
  actorStanding,
  assertMayManageStaff,
  assertBranchInOrganization,
  scopeBranchFilter,
  MANAGER_ROLES,
} = require("@adminServices/staff/staffAccess");

/** Visitor/contractor seed + presence for fire-drill on-site counts (Figma Screen 86). */
const MODULE = ModuleSlug.FIRE_DRILL_EVACUATION;

const VISIT_VIEW = permissionKey(MODULE, PermissionVerb.VIEW);
const VISIT_MANAGE = permissionKey(MODULE, PermissionVerb.MANAGE);

/** App GET/PUT visitor-feedback. Line Manager can read and change org survey settings. */
const VISITOR_SURVEY_SETTINGS_ROLES = [
  ...MANAGER_ROLES,
  MembershipRole.LINE_MANAGER,
];

const VISITOR_SURVEY_VIEW_ROLES = VISITOR_SURVEY_SETTINGS_ROLES;

module.exports = {
  VISIT_VIEW,
  VISIT_MANAGE,
  VISITOR_SURVEY_VIEW_ROLES,
  VISITOR_SURVEY_SETTINGS_ROLES,
  actorStanding,
  assertMayManageStaff,
  assertBranchInOrganization,
  scopeBranchFilter,
  MANAGER_ROLES,
};
