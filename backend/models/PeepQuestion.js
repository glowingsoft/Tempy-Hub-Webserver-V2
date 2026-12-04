const mongoose = require("mongoose");
const { PeepQuestionType, PeepQuestionSource } = require("./domainEnums");

const optionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    score: { type: Number, default: 0 },
    exclusive: { type: Boolean, default: false },
  },
  { _id: false }
);

const peepQuestionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    key: { type: String, required: true, trim: true },
    prompt: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: Object.values(PeepQuestionType),
      required: true,
    },
    options: { type: [optionSchema], default: [] },
    required: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    allowOther: { type: Boolean, default: false },
    source: {
      type: String,
      enum: Object.values(PeepQuestionSource),
      default: PeepQuestionSource.CUSTOM,
    },
  },
  { timestamps: true }
);

peepQuestionSchema.index({ organizationId: 1, key: 1 }, { unique: true });
peepQuestionSchema.index({ organizationId: 1, sortOrder: 1 });

const PeepQuestion =
  mongoose.models.PeepQuestion ||
  mongoose.model("PeepQuestion", peepQuestionSchema);

module.exports = { PeepQuestion };
