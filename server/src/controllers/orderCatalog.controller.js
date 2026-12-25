const mongoose = require("mongoose");
const Explore = require("../models/exploreCategory.model");
const { Artwork, AuditEvent } = require("../models/catalogSupport.model");
const { OrderCategory, OrderProduct, OrderVariant, OrderInventory, OrderMovement } = require("../models/orderCatalog.model");

class CatalogError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const conflict = "Record changed. Reload before editing.";
const sort = { sortOrder: 1, _id: 1 };
const transaction = work => mongoose.connection.transaction(work, {
  readConcern: { level: "snapshot" }, writeConcern: { w: "majority" },
});

function check(condition, message, status = 400) {
  if (!condition) throw new CatalogError(status, message);
}

async function parentId(session) {
  const parent = await Explore.findOne({ code: "order" }).select("_id").session(session);
  check(parent, "Order has not been initialized.", 409);
  return parent._id;
}

exports.categories = async (req, res) => {
  res.json({ categories: await OrderCategory.find({ parentId: await parentId() }).sort(sort).lean() });
};
exports.products = async (req, res) => {
  const products = await OrderProduct.find().sort(sort).lean();
  const variants = await OrderVariant.find().sort(sort).lean();
  res.json({ products, variants });
};
exports.product = async (req, res) => {
  const product = await OrderProduct.findById(req.params.id).lean();
  check(product, "Product not found.", 404);
  res.json({ product, variants: await OrderVariant.find({ productId: product._id }).sort(sort).lean() });
};
exports.inventory = async (req, res) => {
  res.json({ inventory: await OrderInventory.find().lean() });
};
async function stockFor(variantId, session) {
  const stock = await OrderInventory.findOne({ variantId }).session(session);
  check(stock, "Inventory not found.", 404);
  return stock;
}
exports.history = async (req, res) => {
  const stock = await stockFor(req.params.variantId);
  const filter = { inventoryId: stock._id };
  if (req.query.before !== undefined) {
    const before = Number(req.query.before);
    check(Number.isSafeInteger(before) && before > 0, "Invalid history cursor.");
    filter.sequence = { $lt: before };
  }
  const rows = await OrderMovement.find(filter).sort({ sequence: -1 }).limit(51).lean();
  res.json({ movements: rows.slice(0, 50), more: rows.length > 50 });
};

function input(req, fields, needsVersion) {
  const { version, reason, ...values } = req.body || {};
  check(typeof reason === "string" && reason.trim() && reason.length <= 250, "Provide a reason (up to 250 characters).");
  check(!needsVersion || (Number.isSafeInteger(version) && version >= 0), "Provide the current version.");
  check(Object.keys(values).length && Object.keys(values).every(key => fields.includes(key)), "Invalid or missing editable fields.");
  for (const [key, value] of Object.entries(values)) {
    if (["active", "archived"].includes(key)) check(typeof value === "boolean", `Invalid ${key}.`);
    else if (["sortOrder", "price", "packSize", "delta"].includes(key)) check(Number.isSafeInteger(value), `Enter a whole number for ${key}.`);
    else if (key === "images") check(Array.isArray(value) && value.length <= 8, "Choose up to eight images.");
    else if (key !== "imageKey" || value !== null) check(typeof value === "string" && value.length <= 1000, `Invalid ${key}.`);
  }
  return { values, reason: reason.trim(), version, actor: req.user.userId };
}

async function audit(doc, before, command, session) {
  await AuditEvent.create([{
    actor: command.actor, targetType: doc.constructor.modelName, targetId: doc._id,
    action: before ? "edit" : "create", revision: doc.version, reason: command.reason,
    changes: { before, after: doc.toObject() },
  }], { session });
}

async function checkImages(values, session) {
  const images = values.images || [];
  check(images.every(i => i && typeof i.alt === "string" && Number.isSafeInteger(i.position)), "Invalid image details.");
  const keys = images.map(i => i.imageKey);
  if (values.imageKey != null) keys.push(values.imageKey);
  if (!keys.length) return;
  check(keys.every(k => typeof k === "string" && /^[a-f0-9]{64}$/.test(k)), "Invalid image key.");
  check(await Artwork.countDocuments({ _id: { $in: keys } }).session(session) === keys.length, "Use distinct uploaded PNG images.");
}

function editor(Model, editable, createOnly, prepare) {
  return async (req, res) => {
    const { id } = req.params;
    const command = input(req, id ? editable : [...editable, ...createOnly], Boolean(id));
    const record = await transaction(async session => {
      const doc = id ? await Model.findById(id).session(session) : new Model();
      check(doc, "Record not found.", 404);
      if (id) check(doc.version === command.version, conflict, 409);
      const before = id ? doc.toObject() : null;
      const values = { ...command.values, updatedBy: command.actor };
      await checkImages(values, session);
      await prepare(doc, values, req.params, session);
      let saved;
      if (!id && Model === OrderVariant) {
        saved = await OrderVariant.createWithInventory(values, session);
      } else {
        doc.set(values);
        if (id) doc.increment();
        saved = await doc.save({ session });
      }
      await audit(saved, before, command, session);
      return saved;
    });
    res.status(id ? 200 : 201).json({ record });
  };
}

const common = ["name", "description", "sortOrder"];
exports.saveCategory = editor(OrderCategory, [...common, "icon", "imageKey", "active", "archived"], ["code"],
  async (doc, values, params, session) => {
    const parent = await parentId(session);
    if (doc.isNew) values.parentId = parent;
    else check(doc.parentId.equals(parent), "Not an Order category.");
    if (values.archived !== undefined) {
      values.archivedAt = values.archived ? new Date() : null;
      if (values.archived) values.active = false;
      delete values.archived;
    }
  });

exports.saveProduct = editor(OrderProduct, [...common, "categoryId", "images", "status"], ["code"],
  async (doc, values, params, session) => {
    const category = await OrderCategory.findOne({
      _id: values.categoryId ?? doc.categoryId, parentId: await parentId(session),
    }).session(session);
    check(category, "Choose an Order category.");
    if (doc.isNew || (values.categoryId && !doc.categoryId.equals(values.categoryId)) || values.status === "ACTIVE") {
      check(!category.archivedAt, "Choose a non-archived category.");
    }
    if (values.status === "ACTIVE") check(category.active, "Activate the category first.", 409);
  });

exports.saveVariant = editor(OrderVariant, ["price", "active", "sortOrder"], ["sku", "unit", "packSize"],
  async (doc, values, params, session) => {
    if (doc.isNew) values.productId = params.productId;
    // Serialize pack edits with product activation and concurrent last-pack removals.
    const product = await OrderProduct.findByIdAndUpdate(values.productId || doc.productId,
      { $inc: { version: 1 }, $set: { updatedBy: values.updatedBy } }, { session });
    check(product, "Product not found.", 404);
    check(product.status !== "ARCHIVED", "Restore the product before editing packs.", 409);
    if (product.status === "ACTIVE" && doc.active && values.active === false) {
      check(await OrderVariant.exists({ productId: product._id, active: true, _id: { $ne: doc._id } }).session(session),
        "Deactivate the product before disabling its last active pack.", 409);
    }
  });

exports.adjust = async (req, res) => {
  const command = input(req, ["type", "delta", "operationKey"], true);
  const { type, delta, operationKey } = command.values;
  check(typeof operationKey === "string" && /^[\w-]{16,100}$/.test(operationKey), "Provide an operation key.");
  const pause = type === "PAUSE" || type === "RESUME";
  check(pause ? delta === 0 : type === "RECEIVE" ? delta > 0 : type === "LOSS" ? delta < 0 :
    type === "CORRECTION" && Number.isSafeInteger(delta) && delta !== 0, "Invalid stock action or pack count.");
  const result = await transaction(async session => {
    const stock = await stockFor(req.params.variantId, session);
    const previous = await OrderMovement.findOne({ inventoryId: stock._id, operationKey }).session(session);
    if (previous) {
      check(previous.type === type && previous.deltaOnHand === delta && previous.reason === command.reason &&
        previous.actorId?.equals(command.actor) && previous.sequence === command.version + 1, "Operation key already used.", 409);
      return { movement: previous, replayed: true };
    }
    check(stock.version === command.version, conflict, 409);
    const before = stock.toObject();
    if (pause) {
      check(stock.salesPaused !== (type === "PAUSE"), "Sales already in that state.", 409);
      stock.salesPaused = type === "PAUSE";
    }
    stock.onHand += delta;
    check(Number.isSafeInteger(stock.onHand) && stock.onHand >= stock.reserved, "Stock must cover all reserved packs.");
    stock.updatedBy = command.actor;
    await stock.save({ session });
    const movement = await new OrderMovement({
      inventoryId: stock._id, sequence: stock.version, type, operationKey,
      actorId: command.actor, reason: command.reason, deltaOnHand: delta, deltaReserved: 0, deltaSold: 0,
      after: { onHand: stock.onHand, reserved: stock.reserved, sold: stock.sold },
    }).save({ session });
    await audit(stock, before, command, session);
    return { movement };
  });
  res.json(result);
};

exports.errorHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof CatalogError) return res.status(error.status).json({ message: error.message });
  if (error.code === 11000) return res.status(409).json({ message: "Duplicate code, SKU, pack size or inventory operation." });
  if (error.name === "VersionError") return res.status(409).json({ message: conflict });
  if (error.name === "ValidationError") return res.status(400).json({ message: Object.values(error.errors)[0].message });
  if (["CastError", "StrictModeError"].includes(error.name)) return res.status(400).json({ message: "Invalid catalogue value." });
  console.error("Order catalogue failed:", error.name, error.code);
  res.status(503).json({ message: "Order catalogue unavailable. Reload before retrying." });
};
