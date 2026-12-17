const { FamilyReaction } = require("@models/FamilyReaction");
const { FamilyPostPin } = require("@models/FamilyPostPin");
const { FamilyPostReport } = require("@models/FamilyPostReport");
const { toObjectId } = require("./familyPipeline");

/** Wall posts this user reported — hidden on their family/wall feeds only. */
const postIdsReportedBy = (userId) =>
  userId
    ? FamilyPostReport.distinct("postId", {
        reporterId: toObjectId(userId),
        postId: { $type: "objectId" },
      })
    : Promise.resolve([]);

/** Family uploads this user reported — hidden on their family timeline only. */
const uploadIdsReportedBy = (userId) =>
  userId
    ? FamilyPostReport.distinct("uploadId", {
        reporterId: toObjectId(userId),
        uploadId: { $type: "objectId" },
      })
    : Promise.resolve([]);

const notReportedByMe = (postIds = []) =>
  postIds.length ? { _id: { $nin: postIds } } : {};

/** reactionCount and, for the caller, reactedByMe. Uploads match uploadId; wall posts match postId. */
const reactionStats = (userId = null) => [
  {
    $lookup: {
      from: FamilyReaction.collection.name,
      let: {
        itemId: "$_id",
        isUpload: { $eq: ["$kind", "upload"] },
      },
      pipeline: [
        {
          $match: {
            $expr: {
              $cond: [
                "$$isUpload",
                { $eq: ["$uploadId", "$$itemId"] },
                { $eq: ["$postId", "$$itemId"] },
              ],
            },
          },
        },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            mine: {
              $sum: {
                $cond: [
                  { $eq: ["$userId", userId ? toObjectId(userId) : null] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ],
      as: "reactionStats",
    },
  },
  {
    $addFields: {
      reactionCount: {
        $ifNull: [{ $arrayElemAt: ["$reactionStats.count", 0] }, 0],
      },
      reactedByMe: {
        $gt: [
          { $ifNull: [{ $arrayElemAt: ["$reactionStats.mine", 0] }, 0] },
          0,
        ],
      },
    },
  },
];

const pinnedByMe = (userId = null) => [
  {
    $lookup: {
      from: FamilyPostPin.collection.name,
      let: {
        itemId: "$_id",
        isUpload: { $eq: ["$kind", "upload"] },
      },
      pipeline: [
        {
          $match: {
            $expr: {
              $and: [
                {
                  $cond: [
                    "$$isUpload",
                    { $eq: ["$uploadId", "$$itemId"] },
                    { $eq: ["$postId", "$$itemId"] },
                  ],
                },
                { $eq: ["$userId", userId ? toObjectId(userId) : null] },
              ],
            },
          },
        },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ],
      as: "myPin",
    },
  },
  { $addFields: { isPinnedByMe: { $gt: [{ $size: "$myPin" }, 0] } } },
];

/** Wall posts show the photo as uploaded; only family uploads are ever blurred. */
const postPhotos = {
  $map: {
    input: "$media",
    as: "media",
    in: { mediaId: "$$media._id", url: "$$media.url" },
  },
};

module.exports = {
  reactionStats,
  pinnedByMe,
  postPhotos,
  postIdsReportedBy,
  uploadIdsReportedBy,
  notReportedByMe,
};
