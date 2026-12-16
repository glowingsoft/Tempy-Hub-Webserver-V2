const {
  runKioskOfflineAlerts,
} = require("@adminServices/kiosk/kioskOfflineNotifyService");

const runKioskOfflineCron = async () => {
  await runKioskOfflineAlerts();
};

module.exports = { runKioskOfflineCron };
