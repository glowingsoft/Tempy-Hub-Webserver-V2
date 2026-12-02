const { sharedPhotoMatch } = require("@utils/photoSharing");
const { FamilyUpload } = require("@models/FamilyUpload");
const { FamilyPost } = require("@models/FamilyPost");
const { FamilyMedia } = require("@models/FamilyMedia");
const { FamilyUploadStatus, FamilyPostStatus } = require("@models/domainEnums");
const { toObjectId } = require("@appServices/family/familyPipeline");

// The resident's Photos screen and its "new photos" badges (home, family
// screens) both build on photoStages, so the count always matches the list.

const PhotoTab = { ALL: "all", FAMILY: "family", HOME: "home" };

const textOf = (field) => ({ $ifNull: [field, ""] });

const familyPhotoStages = ({ residentId, organizationId }) => [
  {
    $match: {
      residentId,
      organizationId,
      status: FamilyUploadStatus.APPROVED,
    },
  },
  {
    $project: {
      source: { $literal: PhotoTab.FAMILY },
      sortAt: "$decidedAt",
      authorId: 1,
      mediaIds: 1,
      title: textOf("$message"),
    },
  },
];

const homePhotoStages = ({ residentId, organizationId }) => [
  {
    $match: {
      organizationId,
      taggedResidentIds: residentId,
      status: FamilyPostStatus.PUBLISHED,
    },
  },
  {
    $project: {
      source: { $literal: PhotoTab.HOME },
      sortAt: "$createdAt",
      authorId: 1,
      mediaIds: 1,
      title: {
        $cond: [
          { $gt: [{ $strLenCP: textOf("$title") }, 0] },
          "$title",
          textOf("$message"),
        ],
      },
    },
  },
];

/** One row per visible photo: family uploads + home posts tagging the resident. */
const photoStages = ({ scope, sharing, tab, since = null }) => [
  ...familyPhotoStages(scope),
  {
    $unionWith: {
      coll: FamilyPost.collection.name,
      pipeline: homePhotoStages(scope),
    },
  },
  { $match: sharedPhotoMatch(sharing, "sortAt") },
  ...(since ? [{ $match: { sortAt: { $gt: since } } }] : []),
  ...(tab === PhotoTab.ALL ? [] : [{ $match: { source: tab } }]),
  { $unwind: "$mediaIds" },
  {
    $lookup: {
      from: FamilyMedia.collection.name,
      localField: "mediaIds",
      foreignField: "_id",
      as: "media",
    },
  },
  { $unwind: "$media" },
];

/** Photos on the "All" tab shared since the resident last opened Photos. */
const countNewPhotos = async ({ residentId, organizationId, sharing }) => {
  const scope = {
    residentId: toObjectId(residentId),
    organizationId: toObjectId(organizationId),
  };
  const [result] = await FamilyUpload.aggregate([
    ...photoStages({
      scope,
      sharing,
      tab: PhotoTab.ALL,
      since: sharing.photosSeenAt,
    }),
    { $count: "count" },
  ]);
  return result?.count || 0;
};

module.exports = { PhotoTab, textOf, photoStages, countNewPhotos };
