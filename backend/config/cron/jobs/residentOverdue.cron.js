const {
  alertOverdueResidents,
  BATCH,
} = require("@adminServices/residents/residentOverdueService");

const MAX_ROUNDS = 10;

const runResidentOverdueCron = async () => {
  let scanned = 0;
  let alerted = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const result = await alertOverdueResidents();
    scanned += result.scanned;
    alerted += result.alerted;
    if (result.scanned < BATCH) break;
  }
  if (!alerted) return;

  const payload = {
    job: "resident-overdue",
    scanned,
    alerted,
    at: new Date().toISOString(),
  };
  const log = global.logger;
  if (log?.info) log.info("cron resident-overdue", payload);
  else console.log("cron resident-overdue", payload);
};

module.exports = { runResidentOverdueCron };
