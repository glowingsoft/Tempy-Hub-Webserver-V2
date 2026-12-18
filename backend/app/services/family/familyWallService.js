const { User } = require("@models/UserModel");
const { Branch } = require("@models/Branch");
const { Resident } = require("@models/Resident");
const { FamilyPost } = require("@models/FamilyPost");
const { FamilyMedia } = require("@models/FamilyMedia");
const { FamilyReaction } = require("@models/FamilyReaction");
const { FamilyPostPin } = require("@models/FamilyPostPin");
const { FamilyPostView } = require("@models/FamilyPostView");
const { FamilyPostReport } = require("@models/FamilyPostReport");
const { visibleToLink, visibleToAny } = require("@utils/familyPostVisibility");
const { paginateWithFacet } = require("@utils/paginate");
const { AppError } = require("@services/_errors/AppError");
const { toObjectId, isValidObjectId, joinOne } = require("./familyPipeline");
const { toPublicImageUrl } = require("@utils/imageHelper");
const {
  reactionStats,
  pinnedByMe,
  postPhotos,
  postIdsReportedBy,
  notReportedByMe,
} = require("./familyWallPipeline");

const withAuthorPhoto = (row) => ({
  ...row,
  authorPhotoUrl: toPublicImageUrl(row.authorPhotoUrl),
});

const MAX_SEEN_BATCH = 50;
const MAX_REPORT_REASON = 500;
const MAX_MY_PINS = 500;

const isDuplicateKey = (error) => error?.code === 11000;
const { notifyOrgManagers } = require("@adminServices/staff/staffNotify");
const { NotificationTypes } = require("@models/Notifications");

/**
 * Only the residents the caller is linked to are named: a tag on the wall says who it is for,
 * but never reveals another family's resident.
 */
const wallPostStages = ({ userId, linkedResidentIds }) => [
  {
    $lookup: {
      from: FamilyMedia.collection.name,
      localField: "mediaIds",
      foreignField: "_id",
      as: "media",
    },
  },
  {
    $lookup: {
      from: Resident.collection.name,
      localField: "taggedResidentIds",
      foreignField: "_id",
      as: "tagged",
    },
  },
  ...joinOne({
    from: User,
    localField: "authorId",
    as: "author",
    optional: true,
  }),
  ...joinOne({
    from: Branch,
    localField: "branchId",
    as: "branch",
    optional: true,
  }),
  ...reactionStats(userId),
  ...pinnedByMe(userId),
  {
    $addFields: {
      photos: postPhotos,
      taggedResidents: {
        $map: {
          input: {
            $filter: {
              input: "$tagged",
              as: "resident",
              cond: {
                $in: ["$$resident._id", linkedResidentIds.map(toObjectId)],
              },
            },
          },
          as: "resident",
          in: { residentId: "$$resident._id", name: "$$resident.name" },
        },
      },
    },
  },
  {
    $project: {
      _id: 0,
      postId: "$_id",
      branchId: 1,
      homeName: { $ifNull: ["$branch.name", ""] },
      authorId: 1,
      authorName: { $ifNull: ["$author.name", ""] },
      authorPhotoUrl: { $ifNull: ["$author.profileIcon", ""] },
      title: 1,
      message: 1,
      photos: 1,
      taggedResidents: 1,
      isTagged: { $gt: [{ $size: "$taggedResidents" }, 0] },
      audience: { $ifNull: ["$audience", "branch"] },
      isPinned: 1,
      isPinnedByMe: 1,
      reactionCount: 1,
      reactedByMe: 1,
      createdAt: 1,
    },
  },
];

const listWall = async ({ link, userId, links, page, limit, skip }) => {
  const hiddenIds = await postIdsReportedBy(userId);
  const result = await paginateWithFacet({
    model: FamilyPost,
    match: { ...visibleToLink(link), ...notReportedByMe(hiddenIds) },
    page,
    limit,
    skip,
    sort: { isPinned: -1, createdAt: -1, _id: -1 },
    extraDataStages: wallPostStages({
      userId,
      linkedResidentIds: links.map((l) => l.residentId),
    }),
  });
  return { ...result, data: (result.data || []).map(withAuthorPhoto) };
};

const reactionSummary = async ({ postId, userId }) => {
  const [stats] = await FamilyReaction.aggregate([
    { $match: { postId: toObjectId(postId) } },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        mine: {
          $sum: { $cond: [{ $eq: ["$userId", toObjectId(userId)] }, 1, 0] },
        },
      },
    },
  ]);
  return {
    postId,
    reactionCount: stats?.count ?? 0,
    reactedByMe: (stats?.mine ?? 0) > 0,
  };
};

const assertPostVisible = async ({ postId, links }) => {
  if (!isValidObjectId(postId)) throw new AppError("post_not_found", 404);

  const [post] = await FamilyPost.aggregate([
    { $match: { _id: toObjectId(postId), ...visibleToAny(links) } },
    { $project: { organizationId: 1, branchId: 1 } },
  ]);
  if (!post) throw new AppError("post_not_found", 404);
  return post;
};

const listPinned = async ({ userId, links, page, limit, skip }) => {
  const pins = await FamilyPostPin.find({
    userId: toObjectId(userId),
    postId: { $type: "objectId" },
  })
    .sort({ createdAt: -1 })
    .limit(MAX_MY_PINS)
    .select("postId")
    .lean();

  const result = await paginateWithFacet({
    model: FamilyPost,
    match: {
      ...visibleToAny(links),
      _id: { $in: pins.map((pin) => pin.postId) },
    },
    page,
    limit,
    skip,
    sort: { createdAt: -1, _id: -1 },
    extraDataStages: wallPostStages({
      userId,
      linkedResidentIds: links.map((l) => l.residentId),
    }),
  });
  return { ...result, data: (result.data || []).map(withAuthorPhoto) };
};

const setPinned = async ({ userId, links, postId, pinned }) => {
  if (typeof pinned !== "boolean") throw new AppError("invalid_pinned_flag", 400);
  await assertPostVisible({ postId, links });

  const mine = { postId: toObjectId(postId), userId: toObjectId(userId) };
  if (pinned) {
    try {
      await FamilyPostPin.updateOne(
        mine,
        { $setOnInsert: mine },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
  } else {
    await FamilyPostPin.deleteOne(mine);
  }
  return { postId, isPinnedByMe: pinned };
};

/** One tap. Sending it again changes nothing. */
const addReaction = async ({ userId, links, postId }) => {
  await assertPostVisible({ postId, links });
  try {
    await FamilyReaction.updateOne(
      { postId: toObjectId(postId), userId: toObjectId(userId) },
      {
        $setOnInsert: {
          postId: toObjectId(postId),
          userId: toObjectId(userId),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  return reactionSummary({ postId, userId });
};

const removeReaction = async ({ userId, links, postId }) => {
  await assertPostVisible({ postId, links });
  await FamilyReaction.deleteOne({
    postId: toObjectId(postId),
    userId: toObjectId(userId),
  });
  return reactionSummary({ postId, userId });
};

const sameHome = (link, post) =>
  String(link.organizationId) === String(post.organizationId) &&
  String(link.branchId) === String(post.branchId);

/** The posts the app showed on screen. Only posts the caller may see count, and sending one twice changes nothing. */
const markSeen = async ({ userId, links, postIds }) => {
  if (!Array.isArray(postIds) || !postIds.length)
    throw new AppError("post_ids_required", 400);
  const ids = [...new Set(postIds.map(String))];
  if (ids.length > MAX_SEEN_BATCH) throw new AppError("too_many_posts", 400);
  if (!ids.every(isValidObjectId)) throw new AppError("post_not_found", 404);

  const homes = [
    ...new Map(
      links.map((link) => [`${link.organizationId}:${link.branchId}`, link]),
    ).values(),
  ];
  if (!homes.length) return { seen: 0 };

  const posts = await FamilyPost.aggregate([
    {
      $match: {
        _id: { $in: ids.map(toObjectId) },
        ...visibleToAny(links),
      },
    },
    { $project: { organizationId: 1, branchId: 1 } },
  ]);
  if (!posts.length) return { seen: 0 };

  await FamilyPostView.bulkWrite(
    posts.map((post) => ({
      updateOne: {
        filter: { postId: post._id, userId: toObjectId(userId) },
        update: {
          $setOnInsert: {
            postId: post._id,
            userId: toObjectId(userId),
            organizationId: post.organizationId,
            branchId: post.branchId,
          },
          $addToSet: {
            residentIds: {
              $each: links
                .filter((link) => sameHome(link, post))
                .map((link) => toObjectId(link.residentId)),
            },
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return { seen: posts.length };
};

/** Flag a post for staff. Reporting twice is the same as reporting once, and the poster is never told who. */
const reportPost = async ({ userId, links, postId, reason }) => {
  const post = await assertPostVisible({ postId, links });

  if (reason !== undefined && reason !== null && typeof reason !== "string")
    throw new AppError("report_reason_invalid", 400);
  const text = String(reason ?? "").trim();
  if (text.length > MAX_REPORT_REASON)
    throw new AppError("report_reason_too_long", 400);

  try {
    const result = await FamilyPostReport.updateOne(
      { postId: toObjectId(postId), reporterId: toObjectId(userId) },
      {
        $setOnInsert: {
          postId: toObjectId(postId),
          reporterId: toObjectId(userId),
          organizationId: post.organizationId,
          branchId: post.branchId,
          reason: text,
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount) {
      await notifyOrgManagers({
        organizationId: post.organizationId,
        branchId: post.branchId,
        includeOwner: false,
        preference: "reportedPosts",
        subjectId: userId,
        type: NotificationTypes.REPORTED_POST,
        objectId: post._id,
        objectType: "familyPost",
        title: "Post reported",
        body: "A community post was reported and needs a review.",
      });
    }
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  return { postId, reported: true };
};

module.exports = {
  listWall,
  listPinned,
  setPinned,
  addReaction,
  removeReaction,
  markSeen,
  reportPost,
};
