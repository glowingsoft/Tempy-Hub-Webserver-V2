const moment = require("moment-timezone");
const { Kiosk } = require("@models/Kiosk");
const { Branch } = require("@models/Branch");
const { NotificationExp, NotificationTypes } = require("@models/Notifications");
const { KioskSetupStatus } = require("@models/domainEnums");
const { notifyOrgManagers } = require("@adminServices/staff/staffNotify");
const { DEFAULT_TZ } = require("@adminServices/supervision/supervisionSchedule");

const HEARTBEAT_ONLINE_MS = 2 * 60 * 1000;

const runKioskOfflineAlerts = async (now = new Date()) => {
  const cutoff = new Date(now.getTime() - HEARTBEAT_ONLINE_MS);
  const kiosks = await Kiosk.find({
    setupStatus: KioskSetupStatus.REGISTERED,
    $or: [{ lastHeartbeatAt: null }, { lastHeartbeatAt: { $lt: cutoff } }],
  })
    .select("branchId locationLabel lastHeartbeatAt")
    .lean();
  if (!kiosks.length) return;

  const dayStart = moment.tz(now, DEFAULT_TZ).startOf("day").toDate();
  const sent = await NotificationExp.find({
    type: NotificationTypes.KIOSK_OFFLINE,
    createdAt: { $gte: dayStart },
    objectId: { $in: kiosks.map((row) => row._id) },
  })
    .select("objectId")
    .lean();
  const already = new Set(sent.map((row) => String(row.objectId)));

  const branchIds = [...new Set(kiosks.map((row) => String(row.branchId)))];
  const branches = await Branch.find({ _id: { $in: branchIds } })
    .select("organizationId name")
    .lean();
  const branchById = new Map(branches.map((row) => [String(row._id), row]));

  for (const kiosk of kiosks) {
    if (already.has(String(kiosk._id))) continue;
    const branch = branchById.get(String(kiosk.branchId));
    if (!branch?.organizationId) continue;
    const place = kiosk.locationLabel || branch.name || "a kiosk";
    await notifyOrgManagers({
      organizationId: branch.organizationId,
      branchId: kiosk.branchId,
      includeOwner: false,
      preference: "kioskOffline",
      type: NotificationTypes.KIOSK_OFFLINE,
      objectId: kiosk._id,
      objectType: "kiosk",
      title: "Kiosk offline",
      body: `${place} has missed its heartbeat and looks offline.`,
    });
  }
};

module.exports = { runKioskOfflineAlerts };
