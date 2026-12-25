const router = require("express").Router();
const buyer = require("../controllers/buyerOrder.controller");
const checkout = require("../controllers/checkout.controller");

router.use((req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
router.get("/orders", checkout.list);
router.get("/orders/:orderNo", checkout.detail);
router.post("/orders", checkout.place);
router.get("/addresses", checkout.addresses);
router.post("/addresses", checkout.saveAddress);
router.put("/addresses/:id", checkout.saveAddress);
router.delete("/addresses/:id", checkout.saveAddress);
router.post("/checkout", checkout.quote);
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
