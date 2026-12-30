const express = require("express");
const { rateLimit } = require("express-rate-limit");

const router = express.Router();



const {
  signup,
  login,
  logout,
  forgotPassword,
  verifyOtp,
  resetPassword,
  getProfile,
  updateProfile,
  changePassword,
  createWalletRequest,
  getStudentWalletRequests,
  makePayment,
  getMyTransactions,
  getApprovedVendors,
  getVendorById,
} = require(
  "../controllers/auth.controller"
);
const authMiddleware = require("../middlewares/auth.middleware");
const { registerDevice, unregisterDevice } = require("../controllers/push.controller");
const {
  getNotifications,
  clearNotifications,
  markNotificationsRead,
} = require("../controllers/notification.controller");

router.post("/signup", signup);

router.post("/login", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { success: false, code: "LOGIN_RATE_LIMITED", message: "Too many login attempts. Please try again later." },
}), login);

if (process.env.DP_ACCOUNTS === "true" && process.env.DP_FUNDING === "true") {
  const { activateReviewer } = require("../services/reviewerInvitation.service");
  const { WalletError } = require("../services/walletPosting.service");
  router.post("/reviewer/activate", rateLimit({
    windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: "draft-7", legacyHeaders: false,
    message: { message: "Too many setup attempts. Try again later." },
  }), async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      await activateReviewer(req.body || {});
      res.status(201).json({ success: true });
    } catch (error) {
      if (error instanceof WalletError) return res.status(error.status).json({ message: error.message });
      console.error("Reviewer activation failed:", error.name, error.code);
      res.status(503).json({ message: "Setup could not be confirmed. Try signing in before retrying." });
    }
  });
}

router.delete("/logout", authMiddleware.withFundingReviewer, logout);

router.post("/forgot-password", forgotPassword);

router.post("/verify-otp", verifyOtp);

router.post("/reset-password", resetPassword);

router.get("/profile", authMiddleware.withFundingReviewer, getProfile);

router.put("/profile", authMiddleware, updateProfile);
router.put("/password", authMiddleware, changePassword);

router.post("/wallet/request", authMiddleware, authMiddleware.requireRoles("student", "customer"), createWalletRequest);
router.get("/wallet/requests", authMiddleware, authMiddleware.requireRoles("student", "customer"), getStudentWalletRequests);
router.post("/pay", authMiddleware, authMiddleware.requireRoles("student", "customer"), authMiddleware.requireVerifiedAccount, makePayment);
router.get("/transactions", authMiddleware, getMyTransactions);
router.get("/vendors", authMiddleware, authMiddleware.requireRoles("student", "customer"), getApprovedVendors);
router.get("/vendors/:id", authMiddleware, authMiddleware.requireRoles("student", "customer"), authMiddleware.requireVerifiedAccount, getVendorById);
router.get("/notifications", authMiddleware, getNotifications);
router.put("/notifications/read", authMiddleware, markNotificationsRead);
router.delete("/notifications", authMiddleware, clearNotifications);
router.post("/push/devices", authMiddleware, authMiddleware.requireRoles("student", "customer"), registerDevice);
router.delete("/push/devices", authMiddleware, authMiddleware.requireRoles("student", "customer"), unregisterDevice);

module.exports = router;
