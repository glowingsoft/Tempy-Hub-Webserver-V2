const mongoose = require("mongoose");
const { PeepAuditEntity, PeepAuditAction } = require("./domainEnums");

const changeSchema = new mongoose.Schema(
  {
    field: { type: String, required: true, trim: true },
    from: { type: mongoose.Schema.Types.Mixed, default: null },
    to: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const peepAuditLogSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Branch",
      required: true,
      index: true,
    },
    residentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Resident",
      required: true,
      index: true,
    },
    actorUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    entity: {
      type: String,
      enum: Object.values(PeepAuditEntity),
      required: true,
    },
    action: {
      type: String,
      enum: Object.values(PeepAuditAction),
      required: true,
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    changes: { type: [changeSchema], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

peepAuditLogSchema.index({ organizationId: 1, residentId: 1, createdAt: -1 });
peepAuditLogSchema.index({ residentId: 1, entity: 1, createdAt: -1 });

const PeepAuditLog =
  mongoose.models.PeepAuditLog ||
  mongoose.model("PeepAuditLog", peepAuditLogSchema);

module.exports = { PeepAuditLog };
