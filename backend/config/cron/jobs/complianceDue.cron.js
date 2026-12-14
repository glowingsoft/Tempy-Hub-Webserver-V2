const {
  runComplianceDueAlerts,
} = require("@adminServices/staff/complianceDueNotifyService");

const runComplianceDueCron = async () => {
  await runComplianceDueAlerts();
};

module.exports = { runComplianceDueCron };
