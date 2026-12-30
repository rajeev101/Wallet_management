const Notification = require("../models/notification.model");
const mongoose = require("mongoose");

exports.getNotifications = async (req, res) => {
  try {
    const notifications = await Notification.find({ recipient: req.user.userId, hiddenAt: null }).select("-eventKey")
      .sort({ createdAt: -1 })
      .limit(100);

    const unreadCount = await Notification.countDocuments({
      recipient: req.user.userId,
      hiddenAt: null,
      isRead: { $ne: true },
    });
    res.status(200).json({ success: true, notifications, unreadCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.markNotificationsRead = async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
      !ids.every(id => mongoose.isObjectIdOrHexString(id))) {
    return res.status(400).json({ success: false, message: "Provide 1 to 100 valid notification IDs" });
  }
  try {
    await Notification.updateMany(
      { recipient: req.user.userId, _id: { $in: ids }, isRead: { $ne: true } },
      { $set: { isRead: true } }
    );
    const unreadCount = await Notification.countDocuments({ recipient: req.user.userId, hiddenAt: null, isRead: { $ne: true } });
    res.status(200).json({ success: true, unreadCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.clearNotifications = async (req, res) => {
  try {
    await Notification.updateMany({ recipient: req.user.userId, type: "delivery", hiddenAt: null },
      { $set: { hiddenAt: new Date(), isRead: true } });
    await Notification.deleteMany({ recipient: req.user.userId, type: { $ne: "delivery" } });
    res.status(200).json({ success: true, message: "Notifications cleared successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
