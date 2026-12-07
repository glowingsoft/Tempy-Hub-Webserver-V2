/**
 * Shared enums for Tempy Hub domain models (care-home SaaS).
 * Keep in sync with docs/discovery/2026-08-27-domain-schema.md
 */

const MembershipRole = {
  SUPER_ADMIN: "superAdmin",
  OWNER: "owner",
  SITE_MANAGER: "siteManager",
  LINE_MANAGER: "lineManager",
  STAFF: "staff",
};

/** Higher number = more privilege. One map for grants, login surfaces, and APIs. */
const MembershipRoleRank = {
  [MembershipRole.SUPER_ADMIN]: 5,
  [MembershipRole.OWNER]: 4,
  [MembershipRole.SITE_MANAGER]: 3,
  [MembershipRole.LINE_MANAGER]: 2,
  [MembershipRole.STAFF]: 1,
};

/**
 * Which product the client is (not the same as Membership.role).
 * Login may send this so a line manager cannot enter the owner/platform portal
 * and an owner cannot enter managerApp.
 */
const AppSurface = {
  STAFF_APP: "staffApp",
  MANAGER_APP: "managerApp",
  OWNER_ADMIN: "ownerAdmin",
  PLATFORM_ADMIN: "platformAdmin",
  RESIDENT_APP: "residentApp",
  VISITOR_APP: "visitorApp",
  FAMILY_APP: "familyApp",
};

/** Which client surface a JWT was issued for; route groups validate this. */
const AuthAudience = {
  STAFF: "staff",
  VISITOR: "visitor",
  RESIDENT: "resident",
  FAMILY: "family",
  KIOSK: "kiosk",
};

const StaffInvitationStatus = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  REVOKED: "revoked",
  EXPIRED: "expired",
};

const FamilyInvitationStatus = { ...StaffInvitationStatus };

const VisitorAccountInvitationStatus = { ...StaffInvitationStatus };

const FamilyRelationship = {
  SPOUSE: "spouse",
  PARTNER: "partner",
  SON: "son",
  DAUGHTER: "daughter",
  GRANDSON: "grandson",
  GRANDDAUGHTER: "granddaughter",
  BROTHER: "brother",
  SISTER: "sister",
  NEPHEW: "nephew",
  NIECE: "niece",
  FRIEND: "friend",
  LEGAL_GUARDIAN: "legalGuardian",
  OTHER: "other",
};

/**
 * pending: asked to join, waiting for approval. rejected / cancelled: the request ended.
 * removed: access taken away.
 */
const FamilyMemberStatus = {
  PENDING: "pending",
  ACTIVE: "active",
  INACTIVE: "inactive",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
  REMOVED: "removed",
};

const FamilyCodeStatus = {
  ACTIVE: "active",
  VOIDED: "voided",
};

const FamilyHandoverStatus = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  DECLINED: "declined",
  CANCELLED: "cancelled",
};

const FamilyDataExportStatus = {
  PREPARING: "preparing",
  READY: "ready",
  FAILED: "failed",
};

const FamilyUploadStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
};

const FamilyVisitStatus = {
  REQUESTED: "requested",
  CONFIRMED: "confirmed",
  DECLINED: "declined",
  CANCELLED: "cancelled",
  INVITED: "invited",
};

const FamilyVisitSource = { FAMILY: "family", HOME: "home" };

const FamilyVisitReply = { GOING: "going", CANT_MAKE_IT: "cantMakeIt" };

const FamilyPostStatus = {
  PUBLISHED: "published",
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  REMOVED: "removed",
};

/** Who can see a wall post. A post with none saved is a branch post. */
const FamilyPostAudience = {
  ALL: "all",
  BRANCH: "branch",
  TAGGED: "tagged",
};

const FamilyPostReportStatus = {
  OPEN: "open",
  DISMISSED: "dismissed",
  ACTIONED: "actioned",
};

const FamilyNewsletterStatus = {
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  SENDING: "sending",
  SENT: "sent",
};

/** An issue is the whole round for a site; its items are the residents' own gazettes. */
const FamilyGazetteIssueStatus = {
  BUILDING: "building",
  READY: "ready",
};

const FamilyGazetteItemStatus = {
  BUILDING: "building",
  READY: "ready",
  NO_CONTENT: "noContent",
  NO_FAMILY: "noFamily",
  FAILED: "failed",
  PRINTED: "printed",
};

const FamilyJoinSource = {
  INVITATION: "invitation",
  CODE: "code",
  HOME: "home",
};

/** Owner Staff Dashboard Settings — which cards appear on the staff app home. */
const StaffDashboardCard = {
  CHECK_IN: "checkIn",
  PENDING_LEAVE: "pendingLeave",
};

const ModuleSlug = {
  SIGN_IN_ATTENDANCE: "signInAttendance",
  ROTA_SCHEDULING: "rotaScheduling",
  FIRE_DRILL_EVACUATION: "fireDrillEvacuation",
  PEEP_FLOOR_PLAN: "peepFloorPlan",
  RESIDENTS: "residents",
  DOCUMENTS_ESIGN: "documentsEsign",
  /**
   * Split from the former `leaveShiftBidding`: a customer may run leave in
   * another system while still using shift bidding here, or the reverse.
   */
  LEAVE: "leave",
  SHIFT_BIDDING: "shiftBidding",
  COMPETENCY_SUPERVISION_APPRAISAL: "competencySupervisionAppraisal",
  ONBOARDING_DBS: "onboardingDbs",
  PAYROLL_FORECASTING: "payrollForecasting",
  VISITOR_COMMS: "visitorComms",
  AGENCY_SHIFT_BIDS: "agencyShiftBids",
  FAMILY_ENGAGEMENT: "familyEngagement",
};

const OrganizationStatus = {
  /** Created by the platform operator; waiting for its owner to accept. */
  PENDING_ACTIVATION: "pendingActivation",
  ACTIVE: "active",
  SUSPENDED: "suspended",
};

const BranchStatus = {
  PENDING_ACTIVATION: "pendingActivation",
  ACTIVE: "active",
  SUSPENDED: "suspended",
};

const ActivationCodeStatus = {
  ACTIVE: "active",
  USED: "used",
  REVOKED: "revoked",
  EXPIRED: "expired",
  /** Attempt budget exhausted; must be reissued. */
  LOCKED: "locked",
};

const ActiveInactiveStatus = {
  ACTIVE: "active",
  INACTIVE: "inactive",
};

const StaffProfileStatus = {
  ACTIVE: "active",
  INACTIVE: "inactive",
  ON_LEAVE: "onLeave",
};

const JobTitleLevel = {
  ORGANIZATIONAL: "organizational",
  SITE_MANAGEMENT: "siteManagement",
  LINE_MANAGEMENT: "lineManagement",
  STAFF: "staff",
};

const StaffAssetStatus = {
  ASSIGNED: "assigned",
  RETURNED: "returned",
};

const ShiftStatus = {
  /** Vacant and available to claim; `staffId` is null. */
  OPEN: "open",
  SCHEDULED: "scheduled",
  CANCELLED: "cancelled",
  COMPLETED: "completed",
};

/** How far an open shift is advertised for claiming. */
const ShiftVisibility = {
  BRANCH: "branch",
  ORGANIZATION: "organization",
};

const ShiftClaimStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  WITHDRAWN: "withdrawn",
};

const CheckInMethod = {
  KIOSK: "kiosk",
  PHONE: "phone",
  MANUAL: "manual",
  QR: "qr",
  NFC: "nfc",
};

const PunctualityStatus = {
  ON_TIME: "onTime",
  LATE: "late",
  UNSCHEDULED: "unscheduled",
};

/** Extra hours worked with no rota row until a manager approves. */
const RosterRequestStatus = {
  NONE: "none",
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
};

const PresenceStatus = {
  ON_SITE: "onSite",
  CHECKED_OUT: "checkedOut",
  ON_BREAK: "onBreak",
  ON_LEAVE: "onLeave",
};

const ChangeRequestStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
};

const AdmissionStatus = {
  ADMITTED: "admitted",
  DISCHARGED: "discharged",
};

const ResidentDischargeReason = {
  MOVED_OUT: "movedOut",
  PASSED_AWAY: "passedAway",
  MOVED_TO_ANOTHER_TEMPY_HOME: "movedToAnotherTempyHome",
  OTHER: "other",
};

const CareLevel = {
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
};

const PeepConsentStatus = {
  CONSENT: "consent",
  MCA_BI: "mcaBi",
};

const PeepQuestionType = {
  TEXT: "text",
  SINGLE_SELECT: "singleSelect",
  MULTI_SELECT: "multiSelect",
};

const PeepQuestionSource = {
  SYSTEM: "system",
  CUSTOM: "custom",
};

const PeepRecordStatus = {
  DRAFT: "draft",
  COMPLETED: "completed",
};

const PeepAuditEntity = {
  PEEP: "peep",
  PIN: "pin",
};

const PeepAuditAction = {
  CREATED: "created",
  UPDATED: "updated",
  REMOVED: "removed",
};

const ExternalPersonType = {
  VISITOR: "visitor",
  CONTRACTOR: "contractor",
  PROFESSIONAL: "professional",
  GUEST: "guest",
};

const BadgeType = {
  GUEST: "guest",
  CONTRACTOR: "contractor",
  VIP: "vip",
};

const InvitationStatus = {
  PENDING: "pending",
  AWAITING_GUEST: "awaitingGuest",
  ACCEPTED: "accepted",
  DECLINED: "declined",
  CHECKED_IN: "checkedIn",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
};

const VisitSessionStatus = {
  AWAITING_APPROVAL: "awaitingApproval",
  ON_SITE: "onSite",
  CHECKED_OUT: "checkedOut",
  DENIED: "denied",
};

const VisitMethod = {
  INVITATION: "invitation",
  WALK_IN: "walkIn",
  QR: "qr",
  NFC: "nfc",
};

const KioskSetupStatus = {
  PENDING: "pending",
  REGISTERED: "registered",
};

const KioskActivityType = {
  CHECK_IN: "checkIn",
  CHECK_OUT: "checkOut",
};

const KioskMode = {
  LOCKED: "locked",
  SETUP: "setup",
};

const KioskDeviceType = {
  IPAD: "ipad",
  ANDROID: "android",
};

const KioskPairingStatus = {
  PENDING_CONFIRMATION: "pendingConfirmation",
  CONFIRMED: "confirmed",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
};

const KioskWidgetType = {
  IMAGE: "image",
  QR: "qr",
  TEXT: "text",
  LINK: "link",
};

const KioskWidgetPlacement = {
  HOME: "home",
  CHECKOUT: "checkout",
};

/** Only used when type is text. */
const KioskTextKind = {
  QUOTE_OF_THE_DAY: "quoteOfTheDay",
  GREETING: "greeting",
  PLAIN: "plain",
};

const EvacuationType = {
  REAL: "real",
  MOCK: "mock",
};

const EvacuationStatus = {
  ACTIVE: "active",
  CLOSED: "closed",
};

const DrillKind = {
  DAY: "day",
  NIGHT: "night",
  COMPARTMENT: "compartment",
  FALSE_ALARM: "falseAlarm",
};

const FamilyAlertStatus = {
  NOT_SENT: "notSent",
  ALERT_SENT: "alertSent",
  ALL_CLEAR_SENT: "allClearSent",
};

const FamilyUpdatePreset = {
  ALL_RESIDENTS_AT_ASSEMBLY_POINT: "allResidentsAtAssemblyPoint",
  FIRE_SERVICE_ON_SITE: "fireServiceOnSite",
  RESIDENTS_BACK_INSIDE: "residentsBackInside",
};

const EvacPersonKind = {
  STAFF: "staff",
  RESIDENT: "resident",
  VISITOR: "visitor",
  CONTRACTOR: "contractor",
};

const EvacCheckStatus = {
  SAFE: "safe",
  MISSING: "missing",
  UNKNOWN: "unknown",
  OFF_SITE: "offSite",
};

const ResidentEvacResponse = {
  OK: "ok",
  NEED_HELP: "needHelp",
};

const DocumentScope = {
  ORG: "org",
  BRANCH: "branch",
  PERSONAL: "personal",
};

/** Subject filter on the documents list; distinct from `DocumentScope`, which is visibility. */
const DocumentCategory = {
  HEALTH_AND_SAFETY: "healthAndSafety",
  FIRE: "fire",
  CONTRACTORS: "contractors",
  POLICY: "policy",
  NEWSLETTER: "newsletter",
  OTHER: "other",
};

/** Who the document is shown to. Kiosk policies use visitor / contractor. */
const DocumentAudience = {
  STAFF: "staff",
  VISITOR: "visitor",
  CONTRACTOR: "contractor",
};

const ComplianceRecordStatus = {
  DUE: "due",
  COMPLETED: "completed",
  OVERDUE: "overdue",
  CANCELLED: "cancelled",
};

const RequirementType = {
  TRAINING: "training",
  COMPETENCY: "competency",
};

const RequirementAssignmentSource = {
  JOB_TITLE: "jobTitle",
  DEPARTMENT: "department",
  MANUAL: "manual",
};

/** Staff-uploaded competency/training evidence. Valid only after accept. */
const EvidenceRequestStatus = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  REJECTED: "rejected",
};

/** Derived from dates. Never stored on the assignment. */
const RequirementCellStatus = {
  VALID: "valid",
  DUE_SOON: "due_soon",
  EXPIRED: "expired",
  IN_PROGRESS: "in_progress",
  NA: "na",
};

/** Stored on a supervision or appraisal row. Due and overdue are calculated. */
const ComplianceMeetingStatus = {
  SCHEDULED: "scheduled",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

/** Only `annual` drives the appraisal due date and lock. */
const AppraisalKind = {
  ANNUAL: "annual",
  OTHER: "other",
};

const LeaveType = {
  ANNUAL: "annual",
  SICK: "sick",
  ABSENCE: "absence",
  UNPAID: "unpaid",
  COMPASSIONATE: "compassionate",
  PARENTAL: "parental",
  OTHER: "other",
};

const LeaveRequestStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
  /** Settled and archived: taken, or recorded after the fact by a manager. */
  CLOSED: "closed",
};

/** Who raised the leave: the staff member, or a manager on their behalf. */
const LeaveRequestSource = {
  STAFF_REQUEST: "staffRequest",
  MANAGER_RECORDED: "managerRecorded",
};

const ResidentMediaType = {
  PHOTO: "photo",
  VIDEO: "video",
  DOCUMENT: "document",
};

const ResidentMediaReviewStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
};

const VisitRequestStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  DECLINED: "declined",
  CANCELLED: "cancelled",
};

const PersonCategoryAppliesTo = {
  VISITOR: "visitor",
  CONTRACTOR: "contractor",
  GUEST: "guest",
  ANY: "any",
};

const VisitorSurveyQuestionType = {
  YES_NO: "yesNo",
  SINGLE_SELECT: "singleSelect",
  RATING: "rating",
  TEXT: "text",
};

const VisitorSurveyQuestionSource = {
  SYSTEM: "system",
  CUSTOM: "custom",
};

const VisitorSurveyResponseSource = {
  ADMIN_MANUAL: "adminManual",
  KIOSK: "kiosk",
  VISITOR_APP: "visitorApp",
};

module.exports = {
  MembershipRole,
  MembershipRoleRank,
  AppSurface,
  StaffInvitationStatus,
  FamilyInvitationStatus,
  VisitorAccountInvitationStatus,
  FamilyRelationship,
  FamilyMemberStatus,
  FamilyJoinSource,
  FamilyHandoverStatus,
  FamilyDataExportStatus,
  FamilyUploadStatus,
  FamilyVisitStatus,
  FamilyVisitSource,
  FamilyVisitReply,
  FamilyPostStatus,
  FamilyPostReportStatus,
  FamilyPostAudience,
  FamilyNewsletterStatus,
  FamilyGazetteIssueStatus,
  FamilyGazetteItemStatus,
  FamilyCodeStatus,
  AuthAudience,
  StaffDashboardCard,
  ModuleSlug,
  OrganizationStatus,
  BranchStatus,
  ActivationCodeStatus,
  ActiveInactiveStatus,
  StaffProfileStatus,
  JobTitleLevel,
  StaffAssetStatus,
  ShiftStatus,
  ShiftVisibility,
  ShiftClaimStatus,
  CheckInMethod,
  PunctualityStatus,
  RosterRequestStatus,
  PresenceStatus,
  ChangeRequestStatus,
  AdmissionStatus,
  CareLevel,
  ResidentDischargeReason,
  PeepConsentStatus,
  PeepQuestionType,
  PeepQuestionSource,
  PeepRecordStatus,
  PeepAuditEntity,
  PeepAuditAction,
  ExternalPersonType,
  BadgeType,
  InvitationStatus,
  VisitSessionStatus,
  VisitMethod,
  KioskSetupStatus,
  KioskMode,
  KioskActivityType,
  KioskDeviceType,
  KioskPairingStatus,
  KioskWidgetType,
  KioskWidgetPlacement,
  KioskTextKind,
  EvacuationType,
  DrillKind,
  EvacuationStatus,
  FamilyAlertStatus,
  FamilyUpdatePreset,
  EvacPersonKind,
  EvacCheckStatus,
  ResidentEvacResponse,
  DocumentScope,
  DocumentCategory,
  DocumentAudience,
  ComplianceRecordStatus,
  RequirementType,
  RequirementAssignmentSource,
  EvidenceRequestStatus,
  RequirementCellStatus,
  ComplianceMeetingStatus,
  AppraisalKind,
  LeaveType,
  LeaveRequestStatus,
  LeaveRequestSource,
  ResidentMediaType,
  ResidentMediaReviewStatus,
  VisitRequestStatus,
  PersonCategoryAppliesTo,
  VisitorSurveyQuestionType,
  VisitorSurveyQuestionSource,
  VisitorSurveyResponseSource,
};
