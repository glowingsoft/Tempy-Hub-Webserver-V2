const { FamilyUpload } = require("@models/FamilyUpload");
const { FamilyReaction } = require("@models/FamilyReaction");
const { FamilyPostPin } = require("@models/FamilyPostPin");
const { FamilyPostView } = require("@models/FamilyPostView");
const { FamilyPostReport } = require("@models/FamilyPostReport");
const { FamilyUploadStatus } = require("@models/domainEnums");
const { AppError } = require("@services/_errors/AppError");
const { toObjectId, isValidObjectId } = require("./familyPipeline");
const { notifyOrgManagers } = require("@adminServices/staff/staffNotify");
const { NotificationTypes } = require("@models/Notifications");

const MAX_SEEN_BATCH = 50;
const MAX_REPORT_REASON = 500;

const isDuplicateKey = (error) => error?.code === 11000;

const linkedResidentIds = (links) =>
  links.map((link) => toObjectId(link.residentId));

const assertApprovedUploadVisible = async ({ uploadId, links }) => {
  if (!isValidObjectId(uploadId)) throw new AppError("upload_not_found", 404);
  if (!links?.length) throw new AppError("upload_not_found", 404);

  const upload = await FamilyUpload.findOne({
    _id: toObjectId(uploadId),
    status: FamilyUploadStatus.APPROVED,
    residentId: { $in: linkedResidentIds(links) },
  })
    .select("organizationId branchId residentId")
    .lean();
  if (!upload) throw new AppError("upload_not_found", 404);
  return upload;
};

const reactionSummary = async ({ uploadId, userId }) => {
  const [stats] = await FamilyReaction.aggregate([
    { $match: { uploadId: toObjectId(uploadId) } },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        mine: {
          $sum: {
            $cond: [{ $eq: ["$userId", toObjectId(userId)] }, 1, 0],
          },
        },
      },
    },
  ]);
  return {
    uploadId,
    reactionCount: stats?.count ?? 0,
    reactedByMe: Boolean(stats?.mine),
  };
};

const addReaction = async ({ userId, links, uploadId }) => {
  await assertApprovedUploadVisible({ uploadId, links });
  const mine = { uploadId: toObjectId(uploadId), userId: toObjectId(userId) };
  try {
    await FamilyReaction.updateOne(
      mine,
      { $setOnInsert: mine },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  return reactionSummary({ uploadId, userId });
};

const removeReaction = async ({ userId, links, uploadId }) => {
  await assertApprovedUploadVisible({ uploadId, links });
  await FamilyReaction.deleteOne({
    uploadId: toObjectId(uploadId),
    userId: toObjectId(userId),
  });
  return reactionSummary({ uploadId, userId });
};

const setPinned = async ({ userId, links, uploadId, pinned }) => {
  if (typeof pinned !== "boolean") throw new AppError("invalid_pinned_flag", 400);
  await assertApprovedUploadVisible({ uploadId, links });

  const mine = { uploadId: toObjectId(uploadId), userId: toObjectId(userId) };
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
  return { uploadId, isPinnedByMe: pinned };
};

const sameHome = (link, upload) =>
  String(link.organizationId) === String(upload.organizationId) &&
  String(link.branchId) === String(upload.branchId);

const markSeen = async ({ userId, links, uploadIds }) => {
  if (!Array.isArray(uploadIds) || !uploadIds.length)
    throw new AppError("upload_ids_required", 400);
  const ids = [...new Set(uploadIds.map(String))];
  if (ids.length > MAX_SEEN_BATCH) throw new AppError("too_many_uploads", 400);
  if (!ids.every(isValidObjectId)) throw new AppError("upload_not_found", 404);
  if (!links?.length) return { seen: 0 };

  const uploads = await FamilyUpload.find({
    _id: { $in: ids.map(toObjectId) },
    status: FamilyUploadStatus.APPROVED,
    residentId: { $in: linkedResidentIds(links) },
  })
    .select("organizationId branchId residentId")
    .lean();
  if (!uploads.length) return { seen: 0 };

  await FamilyPostView.bulkWrite(
    uploads.map((upload) => ({
      updateOne: {
        filter: { uploadId: upload._id, userId: toObjectId(userId) },
        update: {
          $setOnInsert: {
            uploadId: upload._id,
            userId: toObjectId(userId),
            organizationId: upload.organizationId,
            branchId: upload.branchId,
          },
          $addToSet: {
            residentIds: {
              $each: links
                .filter((link) => sameHome(link, upload))
                .map((link) => toObjectId(link.residentId)),
            },
          },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return { seen: uploads.length };
};

const reportUpload = async ({ userId, links, uploadId, reason }) => {
  const upload = await assertApprovedUploadVisible({ uploadId, links });

  if (reason !== undefined && reason !== null && typeof reason !== "string")
    throw new AppError("report_reason_invalid", 400);
  const text = String(reason ?? "").trim();
  if (text.length > MAX_REPORT_REASON)
    throw new AppError("report_reason_too_long", 400);

  try {
    const result = await FamilyPostReport.updateOne(
      { uploadId: toObjectId(uploadId), reporterId: toObjectId(userId) },
      {
        $setOnInsert: {
          uploadId: toObjectId(uploadId),
          reporterId: toObjectId(userId),
          organizationId: upload.organizationId,
          branchId: upload.branchId,
          reason: text,
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount) {
      await notifyOrgManagers({
        organizationId: upload.organizationId,
        branchId: upload.branchId,
        includeOwner: false,
        preference: "reportedPosts",
        subjectId: userId,
        type: NotificationTypes.REPORTED_POST,
        objectId: upload._id,
        objectType: "familyUpload",
        title: "Family upload reported",
        body: "A family photo was reported and needs a review.",
      });
    }
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  return { uploadId, reported: true };
};

module.exports = {
  addReaction,
  removeReaction,
  setPinned,
  markSeen,
  reportUpload,
};
