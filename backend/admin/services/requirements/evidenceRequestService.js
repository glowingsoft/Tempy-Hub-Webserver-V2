const mongoose = require("mongoose");
const { Requirement } = require("@models/Requirement");
const { RequirementAssignment } = require("@models/RequirementAssignment");
const { RequirementEvidenceRequest } = require("@models/RequirementEvidenceRequest");
const { RequirementRecord } = require("@models/RequirementRecord");
const { StaffProfile } = require("@models/StaffProfile");
const { User } = require("@models/UserModel");
const { AppError } = require("@services/_errors/AppError");
const { paginateWithFacet } = require("@utils/paginate");
const { generateMeta } = require("@utils/responseUtil");
const { toPublicImageUrl } = require("@utils/imageHelper");
const {
  EvidenceRequestStatus,
  StaffProfileStatus,
  RequirementCellStatus,
} = require("@models/domainEnums");
const { cellFromDates } = require("@adminServices/requirements/requirementDates");
const {
  actorStanding,
  resolveScopedSuperviseeIds,
  duplicateKey,
} = require("@adminServices/staff/staffAccess");
const { createRecord } = require("./requirementService");
const { notifyStaff, notifyOrgManagers } = require("@adminServices/staff/staffNotify");
const { NotificationTypes } = require("@models/Notifications");

const STATUSES = new Set(Object.values(EvidenceRequestStatus));

const toOid = (value, key) => {
  if (!mongoose.Types.ObjectId.isValid(value)) throw new AppError(key, 400);
  return new mongoose.Types.ObjectId(String(value));
};

const parseStoredFile = (file) => {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    throw new AppError("document_file_required", 400);
  }
  const key = String(file.key || "").trim();
  if (!key) throw new AppError("document_file_required", 400);
  if (/^https?:\/\//i.test(key)) throw new AppError("document_file_key_invalid", 400);
  const sizeBytes = Number(file.sizeBytes);
  return {
    key,
    originalName: String(file.originalName || "").trim(),
    mimeType: String(file.mimeType || "").trim(),
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
  };
};

const shapeFiles = (documents = []) =>
  documents.map((file) => {
    const raw = typeof file?.toObject === "function" ? file.toObject() : file;
    const key = String(raw?.key || "").trim();
    return {
      key,
      originalName: raw?.originalName || "",
      mimeType: raw?.mimeType || "",
      sizeBytes: raw?.sizeBytes || 0,
      url: toPublicImageUrl(key),
    };
  });

const actorStaffProfile = async (actor, organizationId) => {
  const profile = await StaffProfile.findOne({
    userId: actor._id,
    organizationId,
    status: StaffProfileStatus.ACTIVE,
  })
    .select("_id")
    .lean();
  if (!profile) throw new AppError("staff_profile_not_found", 404);
  return profile;
};

const MAX_EVIDENCE_FILES = 5;

const filesFrom = (documents) => {
  const list = Array.isArray(documents) ? documents : documents ? [documents] : [];
  if (list.length > MAX_EVIDENCE_FILES) {
    throw new AppError("too_many_files", 400, { max: MAX_EVIDENCE_FILES });
  }
  return list.map(parseStoredFile);
};

const requestLookups = [
  {
    $lookup: {
      from: Requirement.collection.name,
      localField: "requirementId",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, type: 1 } }, { $limit: 1 }],
      as: "requirement",
    },
  },
  { $unwind: { path: "$requirement", preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: StaffProfile.collection.name,
      localField: "staffId",
      foreignField: "_id",
      pipeline: [
        { $project: { userId: 1, photoUrl: 1, employeeCode: 1 } },
        {
          $lookup: {
            from: User.collection.name,
            localField: "userId",
            foreignField: "_id",
            pipeline: [{ $project: { name: 1, email: 1, profileIcon: 1 } }, { $limit: 1 }],
            as: "user",
          },
        },
        { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
      ],
      as: "staff",
    },
  },
  { $unwind: { path: "$staff", preserveNullAndEmptyArrays: true } },
];

const shapeRequest = (row) => {
  const plain = typeof row?.toObject === "function" ? row.toObject() : row;
  const staff = plain.staff || {};
  const user = staff.user || {};
  return {
    _id: plain._id,
    assignmentId: plain.assignmentId,
    staffId: plain.staffId,
    requirementId: plain.requirementId,
    branchId: plain.branchId,
    status: plain.status,
    notes: plain.notes || "",
    reviewNotes: plain.reviewNotes || "",
    documents: shapeFiles(plain.documents),
    submittedAt: plain.submittedAt,
    reviewedAt: plain.reviewedAt,
    recordId: plain.recordId || null,
    requirement: plain.requirement
      ? { _id: plain.requirement._id, name: plain.requirement.name || "", type: plain.requirement.type }
      : null,
    staff: {
      _id: staff._id || plain.staffId,
      name: user.name || "",
      email: user.email || "",
      employeeCode: staff.employeeCode || "",
      photoUrl: toPublicImageUrl(staff.photoUrl || user.profileIcon),
    },
  };
};

const loadOwnAssignment = async ({ actor, organizationId, assignmentId }) => {
  const orgOid = toOid(organizationId, "invalid_organization_id");
  const assignmentOid = toOid(assignmentId, "invalid_assignment_id");
  const [profile, assignment] = await Promise.all([
    actorStaffProfile(actor, orgOid),
    RequirementAssignment.findOne({ _id: assignmentOid, organizationId: orgOid }).lean(),
  ]);
  if (!assignment) throw new AppError("assignment_not_found", 404);
  if (String(assignment.staffId) !== String(profile._id)) {
    throw new AppError("insufficient_role", 403);
  }
  const requirement = await Requirement.findOne({
    _id: assignment.requirementId,
    organizationId: orgOid,
  }).lean();
  if (!requirement) throw new AppError("requirement_not_found", 404);
  return { assignment, requirement, orgOid };
};

const submitEvidence = async ({
  actor,
  organizationId,
  assignmentId,
  notes,
  documents,
}) => {
  const { assignment, requirement, orgOid } = await loadOwnAssignment({
    actor,
    organizationId,
    assignmentId,
  });
  if (!requirement.staffEvidenceAllowed) {
    throw new AppError("staff_evidence_not_allowed", 403);
  }

  const latest = await RequirementRecord.findOne({
    assignmentId: assignment._id,
  })
    .sort({ completedAt: -1 })
    .select("completedAt expiresAt")
    .lean();
  const cell = cellFromDates({
    assignment,
    latest,
    requirement,
  });
  if (latest && cell.status === RequirementCellStatus.VALID) {
    throw new AppError("evidence_already_accepted", 409);
  }

  const files = filesFrom(documents);
  if (requirement.evidenceRequired && !files.length) {
    throw new AppError("document_file_required", 400);
  }

  const now = new Date();
  const payload = {
    documents: files,
    notes: String(notes || "").trim(),
    submittedByUserId: actor._id,
    submittedAt: now,
    reviewedByUserId: null,
    reviewedAt: null,
    reviewNotes: "",
    recordId: null,
    status: EvidenceRequestStatus.PENDING,
  };

  const open = await RequirementEvidenceRequest.findOne({
    assignmentId: assignment._id,
    status: EvidenceRequestStatus.PENDING,
  });
  const shaped = async (id) => {
    const [row] = await RequirementEvidenceRequest.aggregate([
      { $match: { _id: id } },
      ...requestLookups,
    ]);
    return row ? shapeRequest(row) : null;
  };

  const notifyPending = (requestId) =>
    notifyOrgManagers({
      organizationId: orgOid,
      branchId: assignment.branchId,
      includeOwner: false,
      subjectId: actor._id,
      type: NotificationTypes.EVIDENCE_PENDING,
      objectId: requestId,
      objectType: "requirementEvidenceRequest",
      title: "Evidence waiting for review",
      body: `${requirement.name} evidence was submitted and is waiting for approval.`,
    });

  if (open) {
    Object.assign(open, payload);
    await open.save();
    await notifyPending(open._id);
    return shaped(open._id);
  }

  try {
    const created = await RequirementEvidenceRequest.create({
      organizationId: orgOid,
      branchId: assignment.branchId,
      assignmentId: assignment._id,
      staffId: assignment.staffId,
      requirementId: assignment.requirementId,
      ...payload,
    });
    await notifyPending(created._id);
    return shaped(created._id);
  } catch (error) {
    if (duplicateKey(error)) throw new AppError("evidence_already_pending", 409);
    throw error;
  }
};

const getMyEvidence = async ({ actor, organizationId, assignmentId }) => {
  const { assignment, orgOid } = await loadOwnAssignment({
    actor,
    organizationId,
    assignmentId,
  });
  const [row] = await RequirementEvidenceRequest.aggregate([
    { $match: { organizationId: orgOid, assignmentId: assignment._id } },
    { $sort: { submittedAt: -1 } },
    { $limit: 1 },
    ...requestLookups,
  ]);
  return row ? shapeRequest(row) : null;
};

const scopedStaffIds = async ({ actor, organizationId, staffId, branchId }) => {
  const standing = await actorStanding(actor, organizationId);
  return resolveScopedSuperviseeIds({
    standing,
    actor,
    organizationId,
    staffId: staffId ? toOid(staffId, "invalid_staff_profile_id") : null,
    branchId,
  });
};

const listEvidenceRequests = async ({
  actor,
  organizationId,
  staffId,
  assignmentId,
  status,
  page,
  limit,
  skip,
}) => {
  const orgOid = toOid(organizationId, "invalid_organization_id");
  const ids = await scopedStaffIds({ actor, organizationId, staffId });
  if (!ids.length) {
    return { data: [], meta: generateMeta(page, limit, 0) };
  }

  const match = {
    organizationId: orgOid,
    staffId: { $in: ids },
  };
  if (assignmentId) match.assignmentId = toOid(assignmentId, "invalid_assignment_id");
  const listedStatus = String(status || EvidenceRequestStatus.PENDING).trim();
  if (listedStatus !== "all") {
    if (!STATUSES.has(listedStatus)) throw new AppError("invalid_evidence_status", 400);
    match.status = listedStatus;
  }

  const { data, meta } = await paginateWithFacet({
    model: RequirementEvidenceRequest,
    match,
    page,
    limit,
    skip,
    sort: { submittedAt: -1 },
    extraDataStages: requestLookups,
  });
  return { data: data.map(shapeRequest), meta };
};

const loadReviewRequest = async ({ actor, organizationId, evidenceRequestId }) => {
  const orgOid = toOid(organizationId, "invalid_organization_id");
  const requestId = toOid(evidenceRequestId, "invalid_evidence_request_id");
  const [row] = await RequirementEvidenceRequest.aggregate([
    { $match: { _id: requestId, organizationId: orgOid } },
    ...requestLookups,
  ]);
  if (!row) throw new AppError("evidence_request_not_found", 404);
  const ids = await scopedStaffIds({ actor, organizationId, staffId: row.staffId });
  if (!ids.length) throw new AppError("insufficient_role", 403);
  return row;
};

const getEvidenceRequest = async (params) => shapeRequest(await loadReviewRequest(params));

const acceptEvidence = async ({ actor, organizationId, evidenceRequestId }) => {
  const row = await loadReviewRequest({ actor, organizationId, evidenceRequestId });
  if (row.status !== EvidenceRequestStatus.PENDING) {
    throw new AppError("evidence_request_not_pending", 400);
  }
  const record = await createRecord({
    actor,
    organizationId,
    assignmentId: row.assignmentId,
    completedAt: row.submittedAt,
    notes: row.notes,
    documents: row.documents,
  });
  await RequirementEvidenceRequest.updateOne(
    { _id: row._id, status: EvidenceRequestStatus.PENDING },
    {
      $set: {
        status: EvidenceRequestStatus.ACCEPTED,
        reviewedByUserId: actor._id,
        reviewedAt: new Date(),
        recordId: record._id,
      },
    }
  );
  await notifyStaff({
    staffId: row.staffId,
    subjectId: actor._id,
    type: NotificationTypes.EVIDENCE_UPDATE,
    objectId: row._id,
    objectType: "requirementEvidenceRequest",
    title: "Evidence accepted",
    body: `${row.requirement?.name || "Your evidence"} was accepted.`,
  });
  return { ...shapeRequest({ ...row, status: EvidenceRequestStatus.ACCEPTED, recordId: record._id }), record };
};

const sendBackEvidence = async ({
  actor,
  organizationId,
  evidenceRequestId,
  notes,
}) => {
  const row = await loadReviewRequest({ actor, organizationId, evidenceRequestId });
  if (row.status !== EvidenceRequestStatus.PENDING) {
    throw new AppError("evidence_request_not_pending", 400);
  }
  const reviewNotes = String(notes || "").trim();
  await RequirementEvidenceRequest.updateOne(
    { _id: row._id, status: EvidenceRequestStatus.PENDING },
    {
      $set: {
        status: EvidenceRequestStatus.REJECTED,
        reviewedByUserId: actor._id,
        reviewedAt: new Date(),
        reviewNotes,
      },
    }
  );
  await notifyStaff({
    staffId: row.staffId,
    subjectId: actor._id,
    type: NotificationTypes.EVIDENCE_UPDATE,
    objectId: row._id,
    objectType: "requirementEvidenceRequest",
    title: "Evidence sent back",
    body: `${row.requirement?.name || "Your evidence"} was not approved.${reviewNotes ? ` ${reviewNotes}` : ""}`,
  });
  return shapeRequest({
    ...row,
    status: EvidenceRequestStatus.REJECTED,
    reviewNotes,
    reviewedAt: new Date(),
  });
};

const REVIEW_DECISIONS = new Set(["accept", "sendBack"]);

const reviewEvidence = async ({
  actor,
  organizationId,
  evidenceRequestId,
  decision,
  notes,
}) => {
  const value = String(decision || "").trim();
  if (!REVIEW_DECISIONS.has(value)) {
    throw new AppError("invalid_evidence_decision", 400);
  }
  if (value === "accept") {
    return acceptEvidence({ actor, organizationId, evidenceRequestId });
  }
  return sendBackEvidence({ actor, organizationId, evidenceRequestId, notes });
};

module.exports = {
  submitEvidence,
  getMyEvidence,
  listEvidenceRequests,
  getEvidenceRequest,
  reviewEvidence,
  shapeFiles,
};
