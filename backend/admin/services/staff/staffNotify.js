const moment = require("moment-timezone");
const { StaffProfile } = require("@models/StaffProfile");
const { Membership } = require("@models/Membership");
const { User } = require("@models/UserModel");
const { notify, quietly } = require("@appServices/family/familyNotify");
const { toObjectId } = require("@appServices/family/familyPipeline");
const {
  sendUserNotifications,
} = require("@commonServices/communication/communicationService");
const {
  MembershipRole,
  ActiveInactiveStatus,
} = require("@models/domainEnums");
const { NotificationTypes } = require("@models/Notifications");

const DEFAULT_TZ = "Europe/London";

const dayOf = (date, timezone) =>
  moment.tz(date, timezone || DEFAULT_TZ).format("D MMM YYYY");

const whenOf = (date, timezone) =>
  moment.tz(date, timezone || DEFAULT_TZ).format("D MMM YYYY [at] h:mm A");

const uniqueReceivers = (receivers, subjectId) =>
  [
    ...new Map(
      (receivers || [])
        .filter(Boolean)
        .map((id) => [String(id), id]),
    ).values(),
  ].filter((id) => String(id) !== String(subjectId || ""));

const unmutedReceivers = async (receivers, preference) => {
  if (!preference || !receivers.length) return receivers;
  const muted = await User.find({
    _id: { $in: receivers },
    [`notificationPreferences.${preference}`]: false,
  })
    .select("_id")
    .lean();
  if (!muted.length) return receivers;
  const off = new Set(muted.map((row) => String(row._id)));
  return receivers.filter((id) => !off.has(String(id)));
};

const deliver = async ({
  receivers,
  subjectId,
  title,
  body,
  type,
  objectId,
  objectType,
}) => {
  const people = uniqueReceivers(receivers, subjectId);
  if (!people.length || !title || !body) return;

  await notify({
    receivers: people,
    subjectId,
    title,
    body,
    type,
    objectId,
    objectType,
  });
  sendUserNotifications({
    recipientIds: people,
    title,
    body,
    sender: subjectId || null,
    objectId: objectId || null,
    saveNotification: false,
    data: {
      type,
      objectType,
      objectId: objectId ? String(objectId) : null,
    },
  });
};

const notifyStaff = ({ staffId, preference, ...notification }) =>
  quietly(async () => {
    const [staff] = await StaffProfile.aggregate([
      { $match: { _id: toObjectId(staffId) } },
      { $project: { userId: 1 } },
    ]);
    if (!staff?.userId) return;
    const receivers = await unmutedReceivers([staff.userId], preference);
    await deliver({ receivers, ...notification });
  });

const notifyUsers = ({ userIds, preference, ...notification }) =>
  quietly(async () => {
    const receivers = await unmutedReceivers(userIds || [], preference);
    await deliver({ receivers, ...notification });
  });

const notifyInviteAccepted = ({ invitedByUserId, acceptedUserId, name, roleLabel, objectId, objectType }) => {
  if (!invitedByUserId || String(invitedByUserId) === String(acceptedUserId || "")) {
    return;
  }
  const who = String(name || "Someone").trim() || "Someone";
  const kind = roleLabel ? ` as ${roleLabel}` : "";
  return notifyUsers({
    userIds: [invitedByUserId],
    subjectId: acceptedUserId,
    type: NotificationTypes.INVITE_ACCEPTED,
    objectId,
    objectType,
    title: "Invitation accepted",
    body: `${who} accepted your invitation${kind}.`,
  });
};

const notifyOrgManagers = ({
  organizationId,
  branchId,
  extraUserIds = [],
  includeOwner = true,
  preference,
  ...notification
}) =>
  quietly(async () => {
    const match = {
      organizationId: toObjectId(organizationId),
      status: ActiveInactiveStatus.ACTIVE,
    };
    const roles = [];
    if (includeOwner) roles.push({ role: MembershipRole.OWNER });
    if (branchId) {
      roles.push({
        role: {
          $in: [MembershipRole.SITE_MANAGER, MembershipRole.LINE_MANAGER],
        },
        branchId: toObjectId(branchId),
      });
    }
    if (!roles.length) return;
    match.$or = roles;

    const managers = await Membership.distinct("userId", match);
    const receivers = await unmutedReceivers(
      [...managers, ...extraUserIds],
      preference,
    );
    await deliver({ receivers, ...notification });
  });

module.exports = {
  notifyStaff,
  notifyOrgManagers,
  notifyUsers,
  notifyInviteAccepted,
  dayOf,
  whenOf,
};
