const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/user.model");
const { AuditEvent } = require("../models/catalogSupport.model");
const { digest } = require("./deviceBinding.service");
const { atomic, WalletError } = require("./walletPosting.service");
const { validatePassword, validationError } = require("../../../shared/validation.mjs");

const Invitation = mongoose.model("ReviewerInvitation", new mongoose.Schema({
  _id: String,
  codeDigest: { type: String, required: true, select: false },
  sent: { type: Boolean, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}));

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
    throw new WalletError(400, "Enter a valid reviewer email.");
  }
  return email;
}

async function inviteReviewer(address) {
  const email = normalizeEmail(address);
  if (await User.exists({ email })) throw new WalletError(409, "An existing account cannot become a reviewer.");
  const code = crypto.randomBytes(32).toString("hex");
  const codeDigest = digest(code);
  await Invitation.updateOne({ _id: email }, {
    $set: { codeDigest, sent: false, expiresAt: new Date(Date.now() + 30 * 60 * 1000) },
  }, { upsert: true });
  await require("./email.service").sendMail({
    from: process.env.EMAIL_USER, to: { address: email },
    subject: "MA-PA Wallet funding reviewer invitation",
    text: `Open the trusted MA-PA Admin sign-in page and choose Set up reviewer. Enter this private code within 30 minutes and choose your own password:\n${code}\nNever share this code. If you were not expecting this invitation, do not use it.`,
  });
  const result = await Invitation.updateOne({ _id: email, codeDigest }, { $set: { sent: true } });
  if (!result.matchedCount) throw new WalletError(409, "Invitation expired or superseded. Use the latest invitation.");
}

async function activateReviewer({ email: address, code, password }) {
  const email = normalizeEmail(address);
  const invalid = () => new WalletError(400, "Invalid or expired invitation. Use the latest code.");
  if (typeof code !== "string" || !/^[a-f0-9]{64}$/.test(code)) throw invalid();
  const error = validationError(validatePassword, password);
  if (error || !password.trim()) throw new WalletError(400, error || "Enter a password.");
  const filter = { _id: email, sent: true, codeDigest: digest(code) };
  if (!await Invitation.exists({ ...filter, expiresAt: { $gt: new Date() } })) throw invalid();
  const hashed = await bcrypt.hash(password, 10);
  await atomic(async session => {
    const invitation = await Invitation.findOneAndDelete({ ...filter, expiresAt: { $gt: new Date() } }, { session });
    if (!invitation || await User.exists({ email }).session(session)) throw invalid();
    const [user] = await User.create([{
      name: "Funding reviewer", email, password: hashed, accountType: "dp_reviewer",
      dpAdminScopes: ["approve"], isVerified: true,
    }], { session });
    await AuditEvent.create([{
      actor: user._id, targetType: "User", targetId: user._id, action: "DP_REVIEWER_ACTIVATED",
    }], { session });
  });
}

module.exports = { inviteReviewer, activateReviewer };
