const mongoose = require("mongoose");
const { EvidenceRequestStatus } = require("./domainEnums");

const storedFileSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    originalName: { type: String, default: "", trim: true },
    mimeType: { type: String, default: "", trim: true },
    sizeBytes: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const requirementEvidenceRequestSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Branch",
      required: true,
      index: true,
    },
    assignmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RequirementAssignment",
      required: true,
      index: true,
    },
    staffId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StaffProfile",
      required: true,
      index: true,
    },
    requirementId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Requirement",
      required: true,
      index: true,
    },
    documents: { type: [storedFileSchema], default: [] },
    notes: { type: String, default: "" },
    status: {
      type: String,
      enum: Object.values(EvidenceRequestStatus),
      default: EvidenceRequestStatus.PENDING,
      index: true,
    },
    submittedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    submittedAt: { type: Date, required: true },
    reviewedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: { type: Date, default: null },
    reviewNotes: { type: String, default: "" },
    recordId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RequirementRecord",
      default: null,
    },
  },
  { timestamps: true }
);

requirementEvidenceRequestSchema.index({ organizationId: 1, status: 1, submittedAt: -1 });
requirementEvidenceRequestSchema.index(
  { assignmentId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: EvidenceRequestStatus.PENDING },
    name: "assignment_pending_evidence",
  }
);

const RequirementEvidenceRequest =
  mongoose.models.RequirementEvidenceRequest ||
  mongoose.model("RequirementEvidenceRequest", requirementEvidenceRequestSchema);

module.exports = { RequirementEvidenceRequest };
