const moment = require("moment-timezone");
const { Resident } = require("@models/Resident");
const { Branch } = require("@models/Branch");
const { Membership } = require("@models/Membership");
const { NotificationTypes } = require("@models/Notifications");
const {
  ActiveInactiveStatus,
  AdmissionStatus,
  MembershipRole,
} = require("@models/domainEnums");
const { notify, familyOf } = require("@appServices/family/familyNotify");
const {
  sendUserNotifications,
} = require("@commonServices/communication/communicationService");

const BATCH = 200;
const DEFAULT_TZ = "Europe/London";
const SITE_ROLES = [MembershipRole.SITE_MANAGER, MembershipRole.LINE_MANAGER];

const overdueMatch = (now) => ({
  admissionStatus: AdmissionStatus.ADMITTED,
  isOut: true,
  expectedReturnAt: { $ne: null, $lte: now },
  overdueAlertedAt: null,
});

/** The site's own managers; the organization's owners when the site has none. */
const managersOf = async ({ organizationId, branchId }) => {
  const active = { organizationId, status: ActiveInactiveStatus.ACTIVE };
  const site = await Membership.distinct("userId", {
    ...active,
    branchId,
    role: { $in: SITE_ROLES },
  });
  if (site.length) return site;
  return Membership.distinct("userId", { ...active, role: MembershipRole.OWNER });
};

const dueOf = (resident, branch) =>
  moment
    .tz(resident.expectedReturnAt, branch?.timezone || DEFAULT_TZ)
    .format("HH:mm [on] D MMM");

const managerMessage = (resident, branch) => {
  const room = resident.roomNumber ? ` (Room ${resident.roomNumber})` : "";
  const from = resident.outDestination ? ` from ${resident.outDestination}` : "";
  return {
    title: "Resident not back yet",
    body: `${resident.name}${room} was expected back${from} by ${dueOf(resident, branch)} and is still marked out at ${branch?.name || "your home"}.`,
  };
};

const nextOfKinMessage = (resident, branch) => ({
  title: `${resident.name} is not back yet`,
  body: `${resident.name} was expected back at ${branch?.name || "the home"} by ${dueOf(resident, branch)} and has not returned yet. The care team has been told.`,
});

/** Saved in-app and pushed to devices. */
const send = async (receivers, { title, body }, resident) => {
  if (!receivers.length) return;
  await notify({
    receivers,
    subjectId: null,
    type: NotificationTypes.RESIDENT_OVERDUE,
    objectId: resident._id,
    objectType: "resident",
    title,
    body,
  });
  await sendUserNotifications({
    recipientIds: receivers,
    title,
    body,
    objectId: resident._id,
    saveNotification: false,
    data: {
      type: NotificationTypes.RESIDENT_OVERDUE,
      objectType: "resident",
      objectId: String(resident._id),
      branchId: String(resident.branchId),
    },
  });
};

const alertOne = async (resident, now) => {
  // Claim first, so a second server process cannot send the same alert.
  const claimed = await Resident.updateOne(
    { _id: resident._id, ...overdueMatch(now) },
    { $set: { overdueAlertedAt: now } },
  );
  if (claimed.modifiedCount !== 1) return 0;

  const [managers, nextOfKin, branch] = await Promise.all([
    managersOf(resident),
    familyOf({
      organizationId: resident.organizationId,
      residentId: resident._id,
      nextOfKinOnly: true,
    }),
    Branch.findById(resident.branchId).select("name timezone").lean(),
  ]);
  if (!managers.length && !nextOfKin.length) return 0;

  await send(managers, managerMessage(resident, branch), resident);
  await send(nextOfKin, nextOfKinMessage(resident, branch), resident);
  return 1;
};

/** One alert per outing; marking the resident out or in again re-arms it. */
const alertOverdueResidents = async ({ now = new Date() } = {}) => {
  const residents = await Resident.find(overdueMatch(now))
    .select(
      "organizationId branchId name roomNumber outDestination expectedReturnAt",
    )
    .sort({ expectedReturnAt: 1 })
    .limit(BATCH)
    .lean();

  let alerted = 0;
  for (const resident of residents) {
    try {
      alerted += await alertOne(resident, now);
    } catch (error) {
      console.error("resident overdue alert failed", error.message);
    }
  }
  return { scanned: residents.length, alerted };
};

module.exports = { alertOverdueResidents, BATCH };
