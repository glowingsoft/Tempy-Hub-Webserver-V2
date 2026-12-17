const mongoose = require("mongoose");

/** One tap on a wall post or family upload. One per person per item. */
const familyReactionSchema = new mongoose.Schema(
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

familyReactionSchema.index(
  { postId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { postId: { $type: "objectId" } } },
);
familyReactionSchema.index(
  { uploadId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { uploadId: { $type: "objectId" } } },
);

const { dropLegacyUniqueIfUnpartial } = require("./dropLegacyUniqueIndex");

const FamilyReaction =
  mongoose.models.FamilyReaction ||
  mongoose.model("FamilyReaction", familyReactionSchema);

dropLegacyUniqueIfUnpartial(FamilyReaction, "postId_1_userId_1");

module.exports = { FamilyReaction };
