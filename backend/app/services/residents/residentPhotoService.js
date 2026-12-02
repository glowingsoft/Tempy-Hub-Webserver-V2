const { Resident } = require("@models/Resident");
const { isSharing, hasSharedPhotos } = require("@utils/photoSharing");
const { User } = require("@models/UserModel");
const { FamilyUpload } = require("@models/FamilyUpload");
const { AppError } = require("@services/_errors/AppError");
const { facetCount } = require("@utils/paginate");
const { generateMeta } = require("@utils/responseUtil");
const {
  toObjectId,
  isValidObjectId,
  joinOne,
} = require("@appServices/family/familyPipeline");
const {
  isFamilyModuleActive,
} = require("@appServices/family/familyAccessService");
const { loadSharing } = require("./residentFamilyService");
const { PhotoTab, textOf, photoStages } = require("./residentPhotoQuery");

const SUBTITLE = "Pictures your family and carers have shared with you.";

const parseTab = (value) => {
  const tab = String(value || PhotoTab.ALL)
    .trim()
    .toLowerCase();
  if (!Object.values(PhotoTab).includes(tab)) {
    throw new AppError("invalid_gallery_tab", 400);
  }
  return tab;
};

const firstName = (value) =>
  String(value || "")
    .trim()
    .split(/\s+/)[0];

const newestFirst = { $sort: { sortAt: -1, "media._id": -1 } };

const tileStages = [
  ...joinOne({
    from: User,
    localField: "authorId",
    as: "author",
    optional: true,
  }),
  {
    $project: {
      _id: 0,
      mediaId: "$media._id",
      url: {
        $cond: [
          { $gt: [{ $strLenCP: textOf("$media.blurredUrl") }, 0] },
          "$media.blurredUrl",
          "$media.url",
        ],
      },
      width: { $ifNull: ["$media.width", 0] },
      height: { $ifNull: ["$media.height", 0] },
      source: 1,
      title: 1,
      authorName: textOf("$author.name"),
      sharedAt: "$sortAt",
    },
  },
];

const toPhoto = ({ authorName, ...photo }, resident) => ({
  ...photo,
  fromName: firstName(authorName) || resident.branchName,
});

const loadPhotoAccess = async (resident) => {
  const sharing = await loadSharing(resident.residentId);
  const familyActive = isFamilyModuleActive(sharing.organization);
  return {
    photoSharing: familyActive && isSharing(sharing),
    visible: familyActive && hasSharedPhotos(sharing),
    sharing,
    scope: {
      residentId: toObjectId(resident.residentId),
      organizationId: toObjectId(sharing.organizationId),
    },
  };
};

const listPhotos = async ({ scope, sharing, tab, page, limit, skip }) => {
  const [result] = await FamilyUpload.aggregate([
    ...photoStages({ scope, sharing, tab }),
    {
      $facet: {
        data: [newestFirst, { $skip: skip }, { $limit: limit }, ...tileStages],
        total: [{ $count: "count" }],
      },
    },
  ]);

  return {
    photos: result.data,
    total: facetCount(result.total),
    page,
    limit,
  };
};

const getPhotosScreen = async ({
  resident,
  tab: requestedTab,
  page,
  limit,
  skip,
  now = new Date(),
}) => {
  const tab = parseTab(requestedTab);
  const { photoSharing, visible, sharing, scope } =
    await loadPhotoAccess(resident);

  const { photos, total } = visible
    ? await listPhotos({ scope, sharing, tab, page, limit, skip })
    : { photos: [], total: 0 };

  if (visible && page === 1) {
    await Resident.updateOne(
      { _id: resident.residentId },
      { $set: { photosSeenAt: now } },
      { timestamps: false },
    );
  }

  return {
    data: {
      subtitle: SUBTITLE,
      photoSharing,
      tab,
      tabs: [
        { key: PhotoTab.ALL, label: "All" },
        { key: PhotoTab.FAMILY, label: "Family" },
        { key: PhotoTab.HOME, label: resident.branchName },
      ],
      photos: photos.map((photo, index) => ({
        ...toPhoto(photo, resident),
        isLatest: page === 1 && index === 0,
      })),
    },
    meta: generateMeta(page, limit, total),
  };
};

const getPhotoScreen = async ({ resident, mediaId, tab: requestedTab }) => {
  const tab = parseTab(requestedTab);
  const notFound = () => new AppError("resident_media_not_found", 404);
  if (!isValidObjectId(mediaId)) throw notFound();

  const { visible, sharing, scope } = await loadPhotoAccess(resident);
  if (!visible) throw notFound();

  const [result] = await FamilyUpload.aggregate([
    ...photoStages({ scope, sharing, tab }),
    {
      $facet: {
        order: [newestFirst, { $project: { _id: 0, mediaId: "$media._id" } }],
        photo: [
          { $match: { "media._id": toObjectId(mediaId) } },
          { $limit: 1 },
          ...tileStages,
        ],
      },
    },
  ]);

  const ids = result.order.map((row) => String(row.mediaId));
  const index = ids.indexOf(String(toObjectId(mediaId)));
  if (index < 0) throw notFound();

  return {
    tab,
    photo: toPhoto(result.photo[0], resident),
    position: index + 1,
    total: ids.length,
    previousMediaId: ids[index - 1] || null,
    nextMediaId: ids[index + 1] || null,
  };
};

module.exports = { getPhotosScreen, getPhotoScreen, PhotoTab };
