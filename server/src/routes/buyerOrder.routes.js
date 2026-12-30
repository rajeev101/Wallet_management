const router = require("express").Router();
const buyer = require("../controllers/buyerOrder.controller");
const checkout = require("../controllers/checkout.controller");
const { WalletError } = require("../services/walletPosting.service");

router.use((req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
router.get("/orders", checkout.list);
router.get("/orders/:orderNo", checkout.detail);
router.post("/orders", checkout.place);
router.get("/addresses", checkout.addresses);
router.post("/addresses", checkout.saveAddress);
router.put("/addresses/:id", checkout.saveAddress);
router.delete("/addresses/:id", checkout.saveAddress);
router.post("/checkout", checkout.quote);
const payment = require("../services/deliveryPayment.service");
router.get("/orders/:orderNo/payment", payment.paymentStatus);
if (process.env.DP_BUYER_PAY === "true" && process.env.DP_QR !== "true") throw new Error("DP_BUYER_PAY requires DP_QR");
if (process.env.DP_QR === "true") {
  const qr = require("../services/deliveryQr.service");
  const { requireVerifiedAccount } = require("../middlewares/auth.middleware");
  router.post("/delivery-payments/preview", requireVerifiedAccount, qr.limit, qr.preview);
  if (process.env.DP_BUYER_PAY === "true") {
    router.post("/delivery-payments/confirm", requireVerifiedAccount, qr.limit, payment.confirm, (error, req, res, next) => {
      if (error instanceof WalletError) return next(error);
      console.error("Delivery payment not confirmed:", error.name, error.code);
      res.status(503).json({ success: false, message: "Payment outcome unknown. Check order payment status before retrying." });
    });
  }
}
router.use(checkout.errorHandler);
router.use(buyer.requireCatalog);
router.get("/categories", buyer.categories);
router.get("/products", buyer.products);
router.get("/products/:code", buyer.product);
router.get("/cart", buyer.cart);
router.put("/cart/items/:variantId", buyer.changeCart);
router.delete("/cart/items/:variantId", buyer.changeCart);
router.delete("/cart", buyer.changeCart);
router.use(buyer.errorHandler);

module.exports = router;
