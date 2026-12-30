const router = require("express").Router();
const { rateLimit } = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/user.model");
const { Partner, Grant, refreshFilter } = require("../models/deliveryPartner.model");
const { AuditEvent } = require("../models/catalogSupport.model");
const { atomic, activeWallet, WalletError } = require("../services/walletPosting.service");
const { validateDevice, digest, DeviceError } = require("../services/deviceBinding.service");
const { validatePassword, validationError } = require("../../../shared/validation.mjs");

const secret = process.env.DP_JWT_SECRET;
if (!secret || Buffer.byteLength(secret) < 32 || secret === process.env.JWT_SECRET) {
  throw new Error("DP_ACCOUNTS requires a separate DP_JWT_SECRET of at least 32 bytes");
}
const audience = "mapa-delivery-partner";
const issuer = "mapa-dp-api";
const role = "delivery_partner";
const denied = () => new DeviceError("DP_ACCESS_DENIED", "Delivery partner authentication failed.", 401);
const validSecret = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

router.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
router.use("/auth", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true,
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { success: false, message: "Too many authentication attempts. Please try again later." },
}));

function mobile(body) {
  const device = validateDevice(body);
  if (!device) throw new DeviceError("MOBILE_DEVICE_REQUIRED", "A registered mobile installation is required.", 400);
  return device;
}

function checkDevice(user, device) {
  const binding = user.deviceBinding;
  if (!binding || binding.id !== device.id || binding.platform !== device.platform ||
    !crypto.timingSafeEqual(Buffer.from(binding.credentialHash, "hex"), Buffer.from(device.credentialHash, "hex"))) {
    throw denied();
  }
}

async function account(id, authVersion, session, status = "ACTIVE") {
  const user = await User.findOne({ _id: id, accountType: role, authVersion }).select("+deviceBinding").session(session);
  const partner = await Partner.findOne({ _id: id, status }).session(session);
  if (!user || !partner) throw denied();
  await activeWallet(user, session);
  return { user, partner };
}

async function audit(user, action, session) {
  await AuditEvent.create([{
    actor: user._id, targetType: "DeliveryPartner", targetId: user._id,
    action, revision: user.authVersion, changes: {},
  }], { session });
}

async function revoke(dpId, session, familyId) {
  await Grant.updateMany({ dpId, state: "ISSUED", kind: "REFRESH", ...(familyId ? { familyId } : {}) },
    { $set: { state: "REVOKED", revokedAt: new Date() } }, { session });
}

async function issue(user, session, previous) {
  const familyId = previous?.familyId || crypto.randomUUID();
  const refreshToken = crypto.randomBytes(32).toString("hex");
  await Grant.create([{
    dpId: user._id, kind: "REFRESH", familyId, authVersion: user.authVersion,
    secretDigest: digest(refreshToken), expiresAt: null,
  }], { session });
  const token = jwt.sign({
    authVersion: user.authVersion, deviceIdHash: digest(user.deviceBinding.id), familyId,
  }, secret, {
    algorithm: "HS256", audience, issuer, subject: String(user._id),
    jwtid: crypto.randomUUID(), expiresIn: "15m",
  });
  return { success: true, token, refreshToken, refreshExpiresAt: null };
}

router.post("/auth/activate", async (req, res) => {
  const body = req.body || {};
  const device = mobile(body);
  if (!validSecret(body.grant)) throw denied();
  const passwordError = validationError(validatePassword, body.password);
  if (passwordError) throw new DeviceError("INVALID_PASSWORD", passwordError, 400);
  const password = await bcrypt.hash(body.password, 12);
  await atomic(async session => {
    const grant = await Grant.findOneAndUpdate({
      secretDigest: digest(body.grant), kind: { $in: ["ENROLL", "RESET"] },
      state: "ISSUED", expiresAt: { $gt: new Date() },
    }, { $set: { state: "USED", usedAt: new Date() } }, { session });
    if (!grant) throw denied();
    const { user, partner } = await account(grant.dpId, grant.authVersion, session, "INVITED");
    if (user.deviceBinding) throw denied();
    user.password = password;
    user.deviceBinding = { ...device, registeredAt: new Date(), lastLoginAt: new Date() };
    user.authVersion += 1;
    partner.status = "ACTIVE";
    partner.activatedAt = new Date();
    await user.save({ session });
    await partner.save({ session });
    await revoke(user._id, session);
    await audit(user, "DP_ACTIVATED", session);
  });
  res.json({ success: true });
});

router.post("/auth/login", async (req, res) => {
  const body = req.body || {};
  const device = mobile(body);
  if (typeof body.email !== "string" || body.email.length > 254 ||
    typeof body.password !== "string" || !body.password || Buffer.byteLength(body.password) > 72) throw denied();
  const candidate = await User.findOne({ email: body.email.trim().toLowerCase(), accountType: role });
  if (!candidate || !await bcrypt.compare(body.password, candidate.password)) throw denied();
  const result = await atomic(async session => {
    const { user } = await account(candidate._id, candidate.authVersion, session);
    checkDevice(user, device);
    user.deviceBinding.lastLoginAt = new Date();
    await user.save({ session });
    await revoke(user._id, session);
    await audit(user, "DP_LOGIN", session);
    return issue(user, session);
  });
  res.json(result);
});

router.post("/auth/refresh", async (req, res) => {
  const body = req.body || {};
  const device = mobile(body);
  if (!validSecret(body.refreshToken)) throw denied();
  const result = await atomic(async session => {
    const grant = await Grant.findOne({
      secretDigest: digest(body.refreshToken), ...refreshFilter(),
    }).session(session);
    if (!grant) throw denied();
    const { user } = await account(grant.dpId, grant.authVersion, session);
    checkDevice(user, device);
    if (grant.state !== "ISSUED") {
      await revoke(user._id, session, grant.familyId);
      await audit(user, "DP_REFRESH_REUSE", session);
      return null;
    }
    grant.state = "USED";
    grant.usedAt = new Date();
    await grant.save({ session });
    return issue(user, session, grant);
  });
  if (!result) throw denied();
  res.json(result);
});

async function authenticate(req, res, next) {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization || "");
  if (!match) throw denied();
  const claims = jwt.verify(match[1], secret, { algorithms: ["HS256"], issuer, audience });
  if (!/^[a-f0-9]{24}$/.test(claims.sub) || typeof claims.familyId !== "string" ||
    !Number.isSafeInteger(claims.authVersion) || !claims.exp) throw denied();
  const { user, partner } = await account(claims.sub, claims.authVersion, null);
  if (!user.deviceBinding || digest(user.deviceBinding.id) !== claims.deviceIdHash ||
    !await Grant.exists({ dpId: user._id, familyId: claims.familyId, ...refreshFilter(),
      state: "ISSUED", authVersion: user.authVersion })) throw denied();
  req.dp = { user, partner, familyId: claims.familyId };
  req.user = { userId: String(user._id), accountType: role };
  req.authSession = { authVersion: user.authVersion };
  next();
}

if (process.env.DP_ASSIGNMENT === "true") {
  router.use("/assignments", authenticate, require("./deliveryAssignment.routes").partner);
  const inbox = require("../controllers/notification.controller");
  const push = require("../controllers/push.controller");
  router.get("/notifications", authenticate, inbox.getNotifications);
  router.put("/notifications/read", authenticate, inbox.markNotificationsRead);
  router.post("/push/devices", authenticate, push.registerDevice);
  router.delete("/push/devices", authenticate, push.unregisterDevice);
  router.patch("/availability", authenticate, async (req, res) => {
    const availability = req.body?.availability;
    if (!["AVAILABLE", "OFF_DUTY"].includes(availability)) throw new WalletError(400, "Invalid availability.");
    const updated = await Partner.findOneAndUpdate({
      _id: req.dp.user._id, status: "ACTIVE", availability: { $ne: "BUSY" },
    }, { $set: { availability }, $inc: { version: 1 } }, { returnDocument: "after" });
    if (!updated) throw new WalletError(409, "Cannot change availability during an assignment.");
    res.json({ success: true, availability: updated.availability });
  });
}

const funding = require("../services/deliveryFunding.service");
router.get("/wallet", authenticate, funding.walletView);
router.get("/transactions", authenticate, funding.history);

router.get("/me", authenticate, (req, res) => {
  const { user, partner } = req.dp;
  res.json({ success: true, partner: {
    partnerCode: partner.partnerCode, name: user.name, email: user.email, phone: user.phone,
    status: partner.status, availability: partner.availability,
  } });
});

router.delete("/auth/session", authenticate, async (req, res) => {
  const { user, familyId } = req.dp;
  await atomic(async session => {
    await revoke(user._id, session, familyId);
    await audit(user, "DP_LOGOUT", session);
  });
  res.json({ success: true });
});

router.use((error, req, res, next) => {
  if (error instanceof jwt.TokenExpiredError) error = new DeviceError("DP_ACCESS_EXPIRED", "Renew the partner session.", 401);
  else if (error instanceof jwt.JsonWebTokenError) error = denied();
  if (error instanceof DeviceError || error instanceof WalletError) {
    return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  }
  console.error("Delivery partner authentication failed:", error.name, error.code);
  res.status(503).json({ success: false, message: "Delivery partner authentication is temporarily unavailable." });
});

module.exports = router;
