const mongoose = require("mongoose");
const { FamilyPostReportStatus } = require("./domainEnums");

/** A family member flagged a wall post or family upload. The poster is never told who. */
const familyPostReportSchema = new mongoose.Schema(
  {
    postId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "FamilyPost",
      default: null,
    },
    uploadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "FamilyUpload",
      default: null,
    },
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Branch",
      required: true,
    },
    reporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reason: { type: String, default: "", trim: true },
    status: {
      type: String,
      enum: Object.values(FamilyPostReportStatus),
      default: FamilyPostReportStatus.OPEN,
    },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

familyPostReportSchema.index(
  { postId: 1, reporterId: 1 },
  { unique: true, partialFilterExpression: { postId: { $type: "objectId" } } },
);
familyPostReportSchema.index(
  { uploadId: 1, reporterId: 1 },
  { unique: true, partialFilterExpression: { uploadId: { $type: "objectId" } } },
);
familyPostReportSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

const { dropLegacyUniqueIfUnpartial } = require("./dropLegacyUniqueIndex");

const FamilyPostReport =
  mongoose.models.FamilyPostReport ||
  mongoose.model("FamilyPostReport", familyPostReportSchema);

dropLegacyUniqueIfUnpartial(FamilyPostReport, "postId_1_reporterId_1");

module.exports = { FamilyPostReport };
