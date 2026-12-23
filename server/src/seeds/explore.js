const Category = require("../models/exploreCategory.model");

const defaults = [
  ["store", "Store", "Computer • Laptop • CCTV • LED", "🏪"],
  ["order", "Order", "Daily needs • Grocery • Fruits • Vegetables", "🧺"],
  ["services", "Services", "Installation • Repair • AMC • Support", "🛠️"],
  ["rent", "Rent", "Router • Laptop • Camera • Other", "📅"],
  ["book-my-table", "Book My Table", "Restaurant • Dining • Meeting • Celebration", "🍽️"],
  ["event-booking", "Event Booking", "Birthday • Wedding • Party • Other events", "🎪"],
];

module.exports = async function seedExplore() {
  await Category.init();
  await Category.bulkWrite(defaults.map(([code, displayName, description, iconKey], index) => ({
    updateOne: {
      filter: { code }, upsert: true, timestamps: false,
      update: { $setOnInsert: new Category({
        code, displayName, description, iconKey, sortOrder: (index + 1) * 10,
        createdAt: new Date(), updatedAt: new Date(),
      }).toObject() },
    },
  })));
};
