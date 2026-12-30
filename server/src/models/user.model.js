const mongoose = require("mongoose");
const { validateSamagraId, validationError, SAMAGRA_ERROR } = require("../../../shared/validation.mjs");

const deviceBindingSchema = new mongoose.Schema({
  id: { type: String, required: true },
  credentialHash: { type: String, required: true },
  name: String,
  platform: { type: String, enum: ["android", "ios"], required: true },
  osVersion: String,
  appVersion: String,
  registeredAt: { type: Date, required: true },
  lastLoginAt: { type: Date, required: true },
}, { _id: false });

const deviceResetSchema = new mongoose.Schema({
  performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  adminName: { type: String, required: true },
  reason: { type: String, required: true },
  resetAt: { type: Date, required: true },
  previousDevice: { type: mongoose.Schema.Types.Mixed, default: null },
}, { _id: true });

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
    },

    password: {
      type: String,
      required: true,
    },

    accountType: {
      type: String,
      enum: ["student", "customer", "vendor", "admin", "delivery_partner", "dp_reviewer"],
      default: "student",
    },

    student_id: {
      type: String,
      trim: true,
      required: [function () { return this.accountType === "student" && (this.isNew || this.isModified("student_id") || this.isModified("accountType")); }, "Student ID is required."],
    },

    samagra_id: {
      type: String,
      trim: true,
      required: [function () { return this.accountType === "customer" && (this.isNew || this.isModified("samagra_id") || this.isModified("accountType")); }, "Samagra ID is required."],
      validate: { validator: function (value) {
        if (this instanceof mongoose.Document && !this.isNew && !this.isModified("samagra_id")) return true;
        if (value == null && this.accountType !== "customer") return true;
        return !validationError(validateSamagraId, value);
      }, message: SAMAGRA_ERROR },
    },

    vendorStatus: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },

    phone: {
      type: String,
      trim: true,
      default: "",
      required: function () { return this.accountType === "delivery_partner"; },
      validate: function (value) {
        return this.accountType !== "delivery_partner" || /^\+[1-9]\d{7,14}$/.test(value);
      },
    },

    profilePicture: {
      type: String,
      default: "",
    },

    isVerified: {
      type: Boolean,
      default: false,
    },

    // Admin-reviewed account verification gate (separate from email `isVerified`).
    // New Student/Customer registrations always default to "unverified".
    accountVerificationStatus: {
      type: String,
      enum: ["unverified", "verified"],
      default: "unverified",
    },

    verificationToken: {
      type: String,
      default: null,
    },

    resetPasswordToken: {
      type: String,
      default: null,
    },

    resetPasswordExpiresAt: {
      type: Date,
      default: null,
    },
    authVersion: { type: Number, default: 0, min: 0 },
    deliveryEligibilityVersion: { type: Number, select: false },
    dpAdminScopes: { type: [{ type: String, enum: ["fund", "approve", "read", "dispatch", "manage"] }], default: undefined, select: false },
    deviceLockEnabled: { type: Boolean, default: true },
    deviceBinding: { type: deviceBindingSchema, default: null, select: false },
    deviceResetHistory: { type: [deviceResetSchema], default: [], select: false },
  },
  {
    timestamps: true,
  }
);

userSchema.index({ accountType: 1, "deviceBinding.id": 1 });
userSchema.index({ phone: 1 }, {
  name: "unique_delivery_partner_phone", unique: true,
  partialFilterExpression: { accountType: "delivery_partner" },
});
userSchema.index({ student_id: 1 }, { name: "unique_student_id", unique: true, collation: { locale: "en", strength: 2 }, partialFilterExpression: { accountType: "student", student_id: { $type: "string", $gt: "" } } });
userSchema.index({ samagra_id: 1 }, { name: "unique_samagra_id", unique: true, collation: { locale: "en", strength: 2 }, partialFilterExpression: { accountType: "customer", samagra_id: { $type: "string", $gt: "" } } });
userSchema.set("toObject", { transform: (document, result) => {
  delete result.deviceBinding;
  delete result.deviceResetHistory;
  return result;
} });

module.exports = mongoose.model("User", userSchema);
