const mongoose = require("mongoose");

/**
 * Someone saw a wall post or family upload. One row per person per item.
 * `residentIds` are the families they belong to at that site.
 */
const familyPostViewSchema = new mongoose.Schema(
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
    residentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Resident" }],
  },
  { timestamps: true },
);

familyPostViewSchema.index(
  { postId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { postId: { $type: "objectId" } } },
);
familyPostViewSchema.index(
  { uploadId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { uploadId: { $type: "objectId" } } },
);

const { dropLegacyUniqueIfUnpartial } = require("./dropLegacyUniqueIndex");

const FamilyPostView =
  mongoose.models.FamilyPostView ||
  mongoose.model("FamilyPostView", familyPostViewSchema);

dropLegacyUniqueIfUnpartial(FamilyPostView, "postId_1_userId_1");

module.exports = { FamilyPostView };
