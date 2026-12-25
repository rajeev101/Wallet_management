const ExploreCategory = require("../models/exploreCategory.model");
const models = require("../models/orderCatalog.model");
const { OrderCategory } = models;

const defaults = [
  ["morning-nasta", "Morning Nasta", "coffee"],
  ["vegetables", "Vegetables", "leaf"],
  ["fruits", "Fruits", "apple"],
  ["daily-needs", "Daily Needs", "shopping-bag"],
];

module.exports = async function seedOrder() {
  const parent = await ExploreCategory.findOne({ code: "order" }).select("_id");
  if (!parent) throw new Error("Missing Explore Order parent. Run the Explore seed first.");
  await Promise.all(Object.values(models).map(model => model.init()));
  return OrderCategory.db.transaction(async session => {
    let inserted = 0;
    for (const [index, [code, name, icon]] of defaults.entries()) {
      const identity = { parentId: parent._id, code };
      if (await OrderCategory.exists(identity).session(session)) continue;
      await new OrderCategory({ ...identity, name, icon, sortOrder: (index + 1) * 10 }).save({ session });
      inserted++;
    }
    return inserted;
  }, { writeConcern: { w: "majority" } });
};
