const WALLET_PAYER_ROLES = ["student", "customer"];

// Preserve legacy Student response fields; never label a Customer as a Student.
const formatTransaction = (transaction) => {
  const result = transaction.toObject();
  if (result.purpose === "DP_COLLECTION") {
    return { _id: result._id, type: result.type, purpose: result.purpose, amount: result.amount,
      status: result.status, createdAt: result.createdAt, currency: result.currency, description: result.description,
      accountHolder: result.fromWallet?.owner, partnerName: result.toWallet?.owner?.name };
  }
  if (result.purpose === "DP_VENDOR") {
    const partner = { name: "Delivery partner", accountType: "delivery_partner" };
    return { _id: result._id, type: result.type, purpose: result.purpose, amount: result.amount,
      status: result.status, createdAt: result.createdAt, currency: result.currency, description: result.description,
      accountHolder: partner, fromWallet: { owner: partner }, toWallet: result.toWallet, vendor: result.toWallet?.owner };
  }
  const holder = result.type === "payment" ? result.fromWallet?.owner : result.toWallet?.owner;
  result.accountHolder = holder;
  if (holder?.accountType === "customer") result.customer = holder;
  else result.student = holder;
  if (result.type === "payment") result.vendor = result.toWallet?.owner;
  if (result.type === "refund") result.vendor = result.fromWallet?.owner;
  return result;
};

module.exports = { WALLET_PAYER_ROLES, formatTransaction };