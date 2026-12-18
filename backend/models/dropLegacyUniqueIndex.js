const mongoose = require("mongoose");

/** Drop a unique index only if it is the old unconstrained one (null ids collide). */
const dropLegacyUniqueIfUnpartial = (model, name) => {
  const run = async () => {
    try {
      const indexes = await model.collection.indexes();
      const idx = indexes.find((row) => row.name === name);
      if (idx && !idx.partialFilterExpression) {
        await model.collection.dropIndex(name);
      }
    } catch (_) {
      /* collection not created yet */
    }
  };
  if (mongoose.connection.readyState === 1) run();
  else mongoose.connection.once("open", run);
};

module.exports = { dropLegacyUniqueIfUnpartial };
