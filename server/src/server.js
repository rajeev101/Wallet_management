const path = require("path");

require("dotenv").config({
  path: path.resolve(__dirname, "../.env"),
});

const app = require("./app");

const connectDB =
  require("./config/db");

const bootstrapAdmin =
  require("./utils/bootstrapAdmin");
const ensureUserWallets =
  require("./utils/ensureUserWallets");
const ensureAccountVerificationStatus =
  require("./utils/ensureAccountVerificationStatus");
const { startPushWorker } = require("./services/push.service");
const seedExplore = require("./seeds/explore");

const PORT =
  process.env.PORT || 5000;

const startServer = async () => {
  await connectDB();
  await require("./models/user.model").init().catch(() => { throw new Error("User identity indexes could not be created. Resolve duplicate Student/Samagra IDs before starting the API."); });
  await bootstrapAdmin();
  const repairedWallets = await ensureUserWallets();

  if (repairedWallets > 0) {
    console.log(`Created ${repairedWallets} missing user wallet(s).`);
  }

  const grandfatheredAccounts = await ensureAccountVerificationStatus();

  if (grandfatheredAccounts > 0) {
    console.log(`Marked ${grandfatheredAccounts} existing account(s) as verified.`);
  }

  await seedExplore();
  await require("./models/cart.model").init();
  const { Order, Checkout, CustomerAddress } = require("./models/order.model");
  await Promise.all([Order.init(), Checkout.init(), CustomerAddress.init()]);
  await require("./services/walletPosting.service").initializeLedger();
  startPushWorker();
  app.listen(PORT, () => {
    console.log(
      `Server running on port ${PORT}`
    );
  });
};

startServer();
