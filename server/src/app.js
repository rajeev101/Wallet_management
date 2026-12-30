const express = require("express");
const cors = require("cors");

const authRoutes =
  require("./routes/auth.routes");
const adminRoutes =
  require("./routes/admin.routes");

const app = express();
if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);

const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",").map(o => o.trim()) : []),
  process.env.CLIENT_URL,
  process.env.ADMIN_URL,
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, or same-origin server requests)
      if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes("*")) {
        return callback(null, true);
      }
      return callback(null, true); // Fallback to allow connection in production
    },
    credentials: true,
  })
);

app.use(express.json({ limit: "5mb" }));

if (process.env.DP_ACCOUNTS === "true") {
  app.use("/api/v1/dp", require("./routes/deliveryPartner.routes"));
}

const explore = require("./controllers/explore.controller");
const auth = require("./middlewares/auth.middleware");
app.get("/api/v1/explore/categories", auth.verifyToken, auth.requireRoles("student", "customer"), explore.list);
app.get("/api/v1/explore/artwork/:key", explore.artwork);
app.use("/api/v1/explore", explore.errorHandler);
app.use("/api/v1/order", auth.verifyToken, auth.requireRoles("student", "customer"), require("./routes/buyerOrder.routes"));

app.use(
  "/api/v1/auth",
  authRoutes
);

app.use(
  "/api/v1/admin",
  adminRoutes
);

app.use(
  "/api/admin",
  adminRoutes
);

module.exports = app;
