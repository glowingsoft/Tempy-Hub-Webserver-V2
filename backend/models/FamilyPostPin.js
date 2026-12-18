const mongoose = require("mongoose");

const familyPostPinSchema = new mongoose.Schema(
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
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true },
);

familyPostPinSchema.index(
  { postId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { postId: { $type: "objectId" } } },
);
familyPostPinSchema.index(
  { uploadId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { uploadId: { $type: "objectId" } } },
);
familyPostPinSchema.index({ userId: 1, createdAt: -1 });

const { dropLegacyUniqueIfUnpartial } = require("./dropLegacyUniqueIndex");

const FamilyPostPin =
  mongoose.models.FamilyPostPin ||
  mongoose.model("FamilyPostPin", familyPostPinSchema);

dropLegacyUniqueIfUnpartial(FamilyPostPin, "postId_1_userId_1");

module.exports = { FamilyPostPin };
