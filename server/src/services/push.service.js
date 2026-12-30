const { Expo } = require("expo-server-sdk");
const PushDevice = require("../models/pushDevice.model");
const PushDelivery = require("../models/pushDelivery.model");
const User = require("../models/user.model");

const expo = new Expo({ accessToken: process.env.EXPO_ACCESS_TOKEN });
const partnerExpo = new Expo({ accessToken: process.env.DP_EXPO_ACCESS_TOKEN });
const receiptDelay = 15 * 60 * 1000;

async function deliver(job) {
  const provider = job.partnerApp ? partnerExpo : expo;
  let ttl = 86400;
  if (job.paymentRequestId) {
    const { PaymentToken } = require("../models/deliveryAssignment.model");
    const request = await PaymentToken.findOne({ attemptId: job.paymentRequestId, state: "ACTIVE" }).select("expiresAt");
    ttl = request ? Math.floor((request.expiresAt.getTime() - Date.now()) / 1000) : 0;
    if (ttl <= 0) {
      await PushDelivery.updateOne({ _id: job._id }, { $set: { status: "failed", completedAt: new Date() }, $unset: { lockedUntil: 1 } });
      return;
    }
  }
  const owner = await User.findOne({ _id: job.recipient, accountType: job.partnerApp ? "delivery_partner" : { $in: ["student", "customer"] } }).select("_id authVersion");
  const version = owner?.authVersion || 0;
  let partnerSession;
  if (owner && job.partnerApp) {
    const { Partner, Grant, refreshFilter } = require("../models/deliveryPartner.model");
    const { Assignment } = require("../models/deliveryAssignment.model");
    const active = await Partner.exists({ _id: owner._id, status: "ACTIVE" });
    const owned = !job.assignmentId || await Assignment.exists({ _id: job.assignmentId, dpId: owner._id, isOpen: true });
    if (active && owned) {
      const grant = await Grant.findOne({ dpId: owner._id, authVersion: version, state: "ISSUED", ...refreshFilter() });
      partnerSession = grant?.familyId;
    }
  }
  const devices = owner && (!job.partnerApp || partnerSession) ? await PushDevice.find({
    owner: job.recipient, partnerSession: partnerSession || { $exists: false }, expiresAt: { $gt: new Date() },
    ...(version ? { authVersion: version } : { $or: [{ authVersion: 0 }, { authVersion: { $exists: false } }] }),
  }).lean() : [];
  const accepted = new Set(job.tickets.map(ticket => ticket.token));
  const messages = devices.filter(device => !accepted.has(device.token)).map(device => ({
    to: device.token, title: job.title, body: job.body, sound: "default", channelId: "transactions", priority: "high", ttl,
    data: { screen: "Notifications", recipientId: String(job.recipient),
      ...(job.deliveryEventId ? { deliveryEventId: String(job.deliveryEventId) } : { transactionId: String(job.transactionId) }) },
  }));
  let retry = false;
  for (const chunk of provider.chunkPushNotifications(messages)) {
    const tickets = await provider.sendPushNotificationsAsync(chunk);
    for (const [index, ticket] of tickets.entries()) {
      const token = chunk[index].to;
      if (ticket.status === "ok") {
        await PushDelivery.updateOne({ _id: job._id }, { $push: { tickets: { token, receiptId: ticket.id } } });
      } else if (ticket.details?.error === "DeviceNotRegistered") {
        await PushDevice.deleteOne({ token, owner: job.recipient });
      } else {
        retry = true;
        console.error("Push ticket rejected:", ticket.details?.error || "UnknownError");
      }
    }
  }
  if (retry) throw new Error("Push delivery temporarily rejected");
  await PushDelivery.updateOne({ _id: job._id }, { $set: { status: "sent", completedAt: new Date(), nextAttemptAt: new Date(Date.now() + receiptDelay) }, $unset: { lockedUntil: 1 } });
}

async function checkReceipts() {
  const jobs = await PushDelivery.find({ status: { $in: ["sent", "failed"] }, "tickets.0": { $exists: true }, nextAttemptAt: { $lte: new Date() } }).limit(10);
  for (const job of jobs) {
    const provider = job.partnerApp ? partnerExpo : expo;
    const resolved = [];
    for (const chunk of provider.chunkPushNotificationReceiptIds(job.tickets.map(ticket => ticket.receiptId))) {
      const receipts = await provider.getPushNotificationReceiptsAsync(chunk);
      for (const ticket of job.tickets) {
        const receipt = receipts[ticket.receiptId];
        if (!receipt) continue;
        resolved.push(ticket.receiptId);
        if (receipt.status === "error") {
          console.error("Push delivery receipt failed:", receipt.details?.error || "UnknownError");
          if (receipt.details?.error === "DeviceNotRegistered") {
            await PushDevice.deleteOne({ token: ticket.token, owner: job.recipient });
          }
        }
      }
    }
    const expired = Date.now() - new Date(job.completedAt).getTime() > 24 * 60 * 60 * 1000;
    await PushDelivery.updateOne({ _id: job._id }, {
      ...(expired ? { $set: { tickets: [] } } : { $pull: { tickets: { receiptId: { $in: resolved } } }, $set: { nextAttemptAt: new Date(Date.now() + receiptDelay) } }),
    });
  }
}

async function runPushWorkerOnce() {
  for (let count = 0; count < 20; count += 1) {
    const now = new Date();
    const deliveryEnabled = process.env.DP_NOTIFY === "true" && process.env.DP_ASSIGNMENT === "true";
    const job = await PushDelivery.findOneAndUpdate({
      ...(deliveryEnabled ? {} : { deliveryEventId: { $exists: false }, partnerApp: { $ne: true } }),
      $or: [
      { status: "pending", nextAttemptAt: { $lte: now } },
      { status: "sending", lockedUntil: { $lte: now } },
    ] }, { $set: { status: "sending", lockedUntil: new Date(Date.now() + 120000) }, $inc: { attempts: 1 } }, { returnDocument: "after", sort: { createdAt: 1 } });
    if (!job) break;
    if (Date.now() - new Date(job.createdAt).getTime() > 24 * 60 * 60 * 1000) {
      await PushDelivery.updateOne({ _id: job._id }, { $set: { status: "failed", completedAt: now }, $unset: { lockedUntil: 1 } });
      continue;
    }
    try { await deliver(job); }
    catch (error) {
      const exhausted = job.attempts >= 8;
      console.error("Push delivery attempt failed:", error.name);
      await PushDelivery.updateOne({ _id: job._id }, {
        $set: { status: exhausted ? "failed" : "pending", nextAttemptAt: new Date(Date.now() + Math.min(3600000, 30000 * 2 ** job.attempts)), ...(exhausted ? { completedAt: new Date() } : {}) },
        $unset: { lockedUntil: 1 },
      });
    }
  }
  await checkReceipts();
}

function startPushWorker() {
  if (process.env.PUSH_NOTIFICATIONS_ENABLED !== "true") return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runPushWorkerOnce(); }
    catch (error) { console.error("Push worker failed:", error.name); }
    finally { running = false; }
  };
  const timer = setInterval(() => { void tick(); }, 10000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

module.exports = { startPushWorker, runPushWorkerOnce };