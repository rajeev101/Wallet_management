const Explore = require("../models/exploreCategory.model");
const Cart = require("../models/cart.model");
const { OrderCategory, OrderProduct, OrderVariant, OrderInventory } = require("../models/orderCatalog.model");

class OrderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

exports.requireCatalog = async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const parent = await Explore.findOne({ code: "order", visibleMobile: true, active: true }).select("_id");
  if (!parent) throw new OrderError(403, "Order catalogue is currently closed.");
  res.locals.scope = { parentId: parent._id, buyerId: req.user.userId };
  next();
};

const visible = parentId => ({ parentId, active: true, archivedAt: null });
const sort = { sortOrder: 1, _id: 1 };
const productFields = "code name description images categoryId sortOrder";
const validId = id => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);

exports.categories = async (req, res) => {
  const categories = await OrderCategory.find(visible(res.locals.scope.parentId))
    .select("code name description icon imageKey").sort(sort).lean();
  res.json({ categories });
};

async function packs(filter, session) {
  const variants = await OrderVariant.find({ ...filter, active: true })
    .select("productId sku unit packSize price priceVersion").session(session).sort(sort).lean();
  const inventory = await OrderInventory.find({ variantId: { $in: variants.map(v => v._id) }, salesPaused: false })
    .select("variantId onHand reserved").session(session).lean();
  const available = new Map(inventory.map(row => [String(row.variantId), Math.min(99, row.onHand - row.reserved)]));
  return variants.map(v => ({ ...v, available: available.get(String(v._id)) ?? 0 }));
}

async function withPacks(products) {
  const variants = await packs({ productId: { $in: products.map(p => p._id) } });
  return products.map(p => ({
    ...p, images: p.images.sort((a, b) => a.position - b.position),
    variants: variants.filter(v => v.productId.equals(p._id)),
  }));
}

exports.products = async (req, res) => {
  const { category, cursor, limit = "20" } = req.query;
  if (typeof category !== "string" || typeof limit !== "string" || !/^(?:[1-9]|[1-4]\d|50)$/.test(limit)) {
    throw new OrderError(400, "Choose a category and page size from 1 to 50.");
  }
  const parent = await OrderCategory.findOne({ ...visible(res.locals.scope.parentId), code: category }).select("_id");
  if (!parent) throw new OrderError(404, "Category unavailable.");
  const filter = { categoryId: parent._id, status: "ACTIVE" };
  if (cursor !== undefined) {
    const match = typeof cursor === "string" && /^(\d+):([a-f0-9]{24})$/.exec(cursor);
    if (!match || !Number.isSafeInteger(Number(match[1]))) throw new OrderError(400, "Invalid product cursor.");
    const sequence = Number(match[1]);
    filter.$or = [{ sortOrder: { $gt: sequence } }, { sortOrder: sequence, _id: { $gt: match[2] } }];
  }
  const rows = await OrderProduct.find(filter).select(productFields).sort(sort).limit(Number(limit) + 1).lean();
  const page = rows.slice(0, Number(limit));
  const last = page.at(-1);
  res.json({ products: await withPacks(page), next: rows.length > page.length ? `${last.sortOrder}:${last._id}` : null });
};

exports.product = async (req, res) => {
  const product = await OrderProduct.findOne({ code: req.params.code, status: "ACTIVE" }).select(productFields).lean();
  if (!product || !await OrderCategory.exists({ ...visible(res.locals.scope.parentId), _id: product.categoryId })) {
    throw new OrderError(404, "Product unavailable.");
  }
  res.json({ product: (await withPacks([product]))[0] });
};

async function currentItems(parentId, items, session) {
  const variants = await packs({ _id: { $in: items.map(item => item.variantId) } }, session);
  const categories = await OrderCategory.distinct("_id", visible(parentId)).session(session);
  const products = await OrderProduct.find({
    _id: { $in: variants.map(v => v.productId) }, categoryId: { $in: categories }, status: "ACTIVE",
  }).select("code name images version").session(session).lean();
  const result = new Map();
  for (const variant of variants) {
    const product = products.find(p => p._id.equals(variant.productId));
    if (product) result.set(String(variant._id), {
      ...variant, name: product.name, code: product.code, productVersion: product.version,
      imageKey: product.images.sort((a, b) => a.position - b.position)[0]?.imageKey,
    });
  }
  return result;
}

function summary(cart, current) {
  let subtotal = 0;
  const items = cart.items.map(({ variantId, quantity, seenPrice, seenPriceVersion }) => {
    const pack = current.get(String(variantId));
    const unavailable = !pack || quantity > pack.available;
    const priceChanged = Boolean(pack && (pack.price !== seenPrice || pack.priceVersion !== seenPriceVersion));
    const amount = unavailable ? 0 : pack.price * quantity;
    const total = Number.isSafeInteger(amount) ? amount : null;
    subtotal = subtotal !== null && Number.isSafeInteger(subtotal + amount) ? subtotal + amount : null;
    return { variantId, quantity, seenPrice, pack: pack ?? null, unavailable, priceChanged, total };
  });
  return { version: cart.version, items, subtotal };
}

exports.currentItems = currentItems;
exports.cart = async (req, res) => {
  const scope = res.locals.scope;
  const cart = await Cart.findOne(scope).lean();
  if (!cart) return res.json({ version: 0, items: [], subtotal: 0 });
  res.json(summary(cart, await currentItems(scope.parentId, cart.items)));
};

const conflict = "Cart changed. Review the refreshed cart and try again.";
exports.changeCart = async (req, res) => {
  const scope = res.locals.scope;
  const { variantId } = req.params;
  const { version, quantity, priceVersion } = req.body || {};
  const adding = req.method === "PUT";
  if (!Number.isSafeInteger(version) || version < 0 || (variantId !== undefined && !validId(variantId)) ||
    (adding && (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99 || !Number.isSafeInteger(priceVersion)))) {
    throw new OrderError(400, "Use the current cart and pack versions and a quantity from 1 to 99.");
  }
  const cart = await Cart.findOne(scope).lean() || { version: 0, items: [] };
  if (cart.version !== version) throw new OrderError(409, conflict);
  const existing = cart.items.find(i => String(i.variantId) === variantId);
  if (!variantId) cart.items = [];
  else if (!adding) cart.items = cart.items.filter(i => String(i.variantId) !== variantId);
  else if (!existing) {
    if (cart.items.length >= 50) throw new OrderError(400, "A cart can contain up to 50 different packs.");
    cart.items.push({ variantId, quantity, addedAt: new Date() });
  }
  const current = await currentItems(scope.parentId, cart.items);
  if (adding) {
    const pack = current.get(variantId);
    if (!pack || quantity > pack.available) throw new OrderError(409, "Not enough stock. Review current availability.");
    if (pack.priceVersion !== priceVersion) throw new OrderError(409, "Price changed. Review the new price before adding.");
    Object.assign(existing || cart.items.at(-1), { quantity, seenPrice: pack.price, seenPriceVersion: pack.priceVersion });
  }
  const result = summary(cart, current);
  if (adding && result.subtotal === null) throw new OrderError(400, "Cart total exceeds the supported amount.");
  const saved = await Cart.findOneAndUpdate({ ...scope, version }, {
    $set: { items: cart.items }, $inc: { version: 1 },
  }, { upsert: version === 0, runValidators: true, returnDocument: "after", writeConcern: { w: "majority" } });
  if (!saved) throw new OrderError(409, conflict);
  res.json({ ...result, version: saved.version });
};

exports.errorHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof OrderError) return res.status(error.status).json({ message: error.message });
  if (error.code === 11000) return res.status(409).json({ message: conflict });
  console.error("Order request failed:", error.name, error.code);
  res.status(503).json({ message: "Order catalogue unavailable. Refresh before trying again." });
};
