const User = require("../models/user.model");

// Grandfathers existing Student/Customer accounts (created before this feature
// shipped) as verified so they are never unintentionally blocked from the
// barcode scanner. Only new registrations default to "unverified".
const ensureAccountVerificationStatus = async () => {
  const result = await User.updateMany(
    { accountType: { $in: ["student", "customer"] }, accountVerificationStatus: { $exists: false } },
    { $set: { accountVerificationStatus: "verified" } }
  );

  return result.modifiedCount || 0;
};

module.exports = ensureAccountVerificationStatus;
