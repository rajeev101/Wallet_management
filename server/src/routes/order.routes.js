const router = require("express").Router();
const catalog = require("../controllers/orderCatalog.controller");
const checkout = require("../controllers/checkout.controller");

router.use("/orders", (req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
router.get("/orders", checkout.list);
router.get("/orders/:orderNo", checkout.detail);
router.patch("/orders/:orderNo", checkout.advance);
router.use(checkout.errorHandler);

router.get("/categories", catalog.categories);
router.post("/categories", catalog.saveCategory);
router.patch("/categories/:id", catalog.saveCategory);
router.get("/products", catalog.products);
router.get("/products/:id", catalog.product);
router.post("/products", catalog.saveProduct);
router.patch("/products/:id", catalog.saveProduct);
router.post("/products/:productId/variants", catalog.saveVariant);
router.patch("/variants/:id", catalog.saveVariant);
router.get("/inventory", catalog.inventory);
router.get("/inventory/:variantId/movements", catalog.history);
router.post("/inventory/:variantId/adjustments", catalog.adjust);
router.use(catalog.errorHandler);

module.exports = router;
