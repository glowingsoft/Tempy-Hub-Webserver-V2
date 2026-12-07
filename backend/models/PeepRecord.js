const mongoose = require("mongoose");
const {
  PeepConsentStatus,
  CareLevel,
  PeepRecordStatus,
} = require("./domainEnums");

const peepAnswerSchema = new mongoose.Schema(
  {
    questionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PeepQuestion",
      required: true,
    },
    key: { type: String, default: "", trim: true },
    prompt: { type: String, default: "", trim: true },
    type: { type: String, default: "" },
    value: { type: mongoose.Schema.Types.Mixed, default: null },
    otherText: { type: String, default: "" },
    score: { type: Number, default: 0 },
    answeredByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    answeredAt: { type: Date, default: null },
  },
  { _id: false }
);

const peepRecordSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    residentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Resident",
      required: true,
      unique: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Branch",
      required: true,
      index: true,
    },
    peepLevel: {
      type: String,
      enum: [...Object.values(CareLevel), null],
      default: null,
    },
    supportNeeds: { type: String, default: "" },
    primaryRoute: { type: String, default: "" },
    secondaryRoute: { type: String, default: "" },
    equipmentRequired: { type: String, default: "" },
    responsibleStaff: { type: String, default: "" },
    reviewDueAt: { type: Date, default: null },
    lastReviewedAt: { type: Date, default: null },
    consentStatus: {
      type: String,
      enum: Object.values(PeepConsentStatus),
      default: PeepConsentStatus.CONSENT,
    },
    mcaBestInterestNotes: { type: String, default: "" },
    mobilityNotes: { type: String, default: "" },
    assistanceRequired: { type: String, default: "" },
    evacuationStrategy: { type: String, default: "" },
    status: {
      type: String,
      enum: Object.values(PeepRecordStatus),
      default: PeepRecordStatus.DRAFT,
    },
    zone: { type: String, default: "" },
    score: { type: Number, default: 0 },
    answers: { type: [peepAnswerSchema], default: [] },
    answeredByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    answeredAt: { type: Date, default: null },
  },
  { timestamps: true }
);

peepRecordSchema.index({ organizationId: 1, branchId: 1, peepLevel: 1 });

const PeepRecord =
  mongoose.models.PeepRecord || mongoose.model("PeepRecord", peepRecordSchema);

module.exports = { PeepRecord };
