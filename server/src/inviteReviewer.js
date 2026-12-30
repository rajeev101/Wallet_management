const readline = require("node:readline/promises");
const mongoose = require("mongoose");
require("dotenv").config({ path: require("node:path").resolve(__dirname, "../.env"), quiet: true });
const { inviteReviewer } = require("./services/reviewerInvitation.service");
const { WalletError } = require("./services/walletPosting.service");

async function run() {
  if (process.env.DP_ACCOUNTS !== "true" || process.env.DP_FUNDING !== "true" || !process.stdin.isTTY) {
    throw new WalletError(400, "Use an interactive terminal with DP accounts and funding enabled.");
  }
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const email = await terminal.question("Independent reviewer's email: ");
    const confirm = await terminal.question("Confirm independent control and authorization to grant approval rights (type INVITE): ");
    if (confirm !== "INVITE") throw new WalletError(400, "Invitation cancelled.");
    await mongoose.connect(process.env.MONGO_URI, { autoCreate: false, autoIndex: false });
    await inviteReviewer(email);
    console.log("Invitation submitted to the mail server. Account creation requires activation.");
  } finally {
    terminal.close();
    await mongoose.disconnect();
  }
}

run().catch(error => {
  console.error(error instanceof WalletError ? error.message : `Reviewer invitation failed: ${error.name}`);
  process.exitCode = 1;
});
