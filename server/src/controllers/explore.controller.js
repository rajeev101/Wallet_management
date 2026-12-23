const mongoose = require("mongoose");
const { createHash } = require("node:crypto");
const { PNG } = require("pngjs");
const Category = require("../models/exploreCategory.model");

const Artwork = mongoose.model("ExploreArtwork", new mongoose.Schema({
  _id: String, png: { type: Buffer, required: true },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: { updatedAt: false } }));

const auditSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  targetType: String, targetId: mongoose.Schema.Types.ObjectId, action: String,
  reason: String, changes: mongoose.Schema.Types.Mixed, revision: Number,
}, { timestamps: { updatedAt: false } });
auditSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
const AuditEvent = mongoose.model("AuditEvent", auditSchema);

// Register a code only when its service can accept new work.
const supportedServices = new Set();
const order = { sortOrder: 1, code: 1 };
const fields = ["displayName", "description", "iconKey", "imageKey", "sortOrder", "active", "visibleMobile", "visibleWeb"];
const adminCard = category => ({ ...category, canActivate: supportedServices.has(category.code) });
const fail = (res, status, message) => res.status(status).json({ success: false, message });

exports.list = async (req, res) => {
  const { channel } = req.query;
  if (channel !== "mobile" && channel !== "web") return fail(res, 400, "Choose mobile or web.");
  const filter = channel === "mobile" ? { visibleMobile: true } : { visibleWeb: true };
  const cards = await Category.find(filter).sort(order)
    .select("code displayName description iconKey imageKey active -_id").lean();
  res.set("Cache-Control", "private, no-cache");
  res.json({ categories: cards.map(card => ({ ...card, active: card.active && supportedServices.has(card.code) })) });
};

exports.adminList = async (req, res) => {
  const categories = await Category.find().sort(order).lean();
  res.set("Cache-Control", "no-store").json({ categories: categories.map(adminCard) });
};

exports.edit = async (req, res) => {
  const { revision, reason, ...changes } = req.body || {};
  const keys = Object.keys(changes);
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof reason !== "string" || !reason.trim() || reason.length > 250 ||
      !keys.length || keys.some(key => !fields.includes(key))) {
    return fail(res, 400, "Provide editable fields, a revision and a change reason.");
  }
  for (const key of keys) {
    const value = changes[key];
    if (["active", "visibleWeb", "visibleMobile"].includes(key)) {
      if (typeof value !== "boolean") return fail(res, 400, "Invalid visibility or activation setting.");
    } else if (key === "sortOrder") {
      if (!Number.isInteger(value) || value < 0 || value > 9999) return fail(res, 400, "Sequence must be an integer from 0 to 9999.");
    } else if (key === "imageKey") {
      if (value !== null && (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value) || !await Artwork.exists({ _id: value }))) {
        return fail(res, 400, "Choose an uploaded image.");
      }
    } else {
      const limit = { displayName: 40, description: 120, iconKey: 12 }[key];
      if (typeof value !== "string" || !value.trim() || value.length > limit) return fail(res, 400, `Invalid ${key}.`);
      changes[key] = value.trim();
    }
  }
  const { code } = req.params;
  if (changes.active && !supportedServices.has(code)) return fail(res, 409, "This service is not ready to launch.");
  const actor = req.user.userId;
  const category = await mongoose.connection.transaction(async session => {
    const previous = await Category.findOneAndUpdate({ code, revision }, {
      $set: { ...changes, updatedBy: actor }, $inc: { revision: 1 },
    }, { session, runValidators: true, returnDocument: "before" }).lean();
    if (!previous) return null;
    await AuditEvent.create([{
      actor, targetType: "ExploreCategory", targetId: previous._id, action: "edit", reason: reason.trim(),
      revision: revision + 1, changes: Object.fromEntries(keys.map(key => [key, { before: previous[key], after: changes[key] }])),
    }], { session });
    return Category.findById(previous._id).session(session).lean();
  });
  if (!category) return fail(res, 409, "Category changed or no longer exists. Reload before editing.");
  res.json({ category: adminCard(category) });
};

exports.upload = async (req, res) => {
  const input = req.body;
  if (!Buffer.isBuffer(input) || input.length < 33 || input.readUInt32BE(16) > 512 ||
      input.readUInt32BE(20) > 512 || input[28] !== 0) {
    return fail(res, 400, "Choose a non-interlaced PNG up to 512 x 512.");
  }
  let png;
  try {
    png = PNG.sync.write(PNG.sync.read(input));
  } catch (error) {
    console.warn("Invalid Explore PNG:", error.message);
    return fail(res, 400, "Could not read the PNG image.");
  }
  const imageKey = createHash("sha256").update(png).digest("hex");
  await Artwork.updateOne({ _id: imageKey }, { $setOnInsert: { png, uploadedBy: req.user.userId } }, { upsert: true });
  res.json({ imageKey });
};

exports.artwork = async (req, res) => {
  const image = await Artwork.findById(req.params.key);
  if (!image) return fail(res, 404, "Image not found.");
  res.set({ "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" })
    .type("png").send(image.png);
};

exports.errorHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === "entity.too.large") return fail(res, 413, "Choose a PNG under 512 KB.");
  console.error("Explore request failed:", error.name, error.code);
  return fail(res, 503, error.code === 20 ? "Category edits require a MongoDB replica set." : "Explore MA-PA is temporarily unavailable.");
};
