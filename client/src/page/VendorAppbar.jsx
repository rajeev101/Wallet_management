import { useEffect, useRef, useState } from "react";
import { Icon } from "./VendorIcon";
import { clearNotifications, getNotifications, markNotificationsRead, logoutSession } from "../api/auth";
import { createNotificationInbox } from "../../../shared/notificationInbox";

const getNameInitials = (name = "Vendor") => {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) {
    return "VN";
  }

  const firstInitial = parts[0].charAt(0);
  const lastInitial =
    parts.length > 1
      ? parts[parts.length - 1].charAt(0)
      : parts[0].charAt(1);

  return `${firstInitial}${lastInitial || ""}`.toUpperCase();
};

const getVendorInfo = (vendor = {}) => {
  if (vendor && (vendor.name || vendor.email)) {
    return {
      name: vendor.name || "Campus Cafe",
      email: vendor.email || "vendor@campus.edu",
      profilePicture: vendor.profilePicture || "",
    };
  }

  try {
    const storedUser = JSON.parse(sessionStorage.getItem("cpacUser") || "{}");

    return {
      name: storedUser.name || "Campus Cafe",
      email: storedUser.email || "vendor@campus.edu",
      profilePicture: storedUser.profilePicture || "",
    };
  } catch {
    return {
      name: "Campus Cafe",
      email: "vendor@campus.edu",
      profilePicture: "",
    };
  }
};

export function VendorTopbarActions({ vendor = {}, onLogout }) {
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const inboxRef = useRef(null);

  const notifRef = useRef(null);
  const profileRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(event) {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setIsNotifOpen(false);
      }

      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setIsProfileOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return undefined;

    const inbox = createNotificationInbox({
      container: notifRef.current,
      load: () => getNotifications(token),
      markRead: ids => markNotificationsRead(token, ids),
      clear: () => clearNotifications(token),
      onChange: data => { setNotifications(data.notifications); setUnreadCount(data.unreadCount); },
      onError: error => console.error("Failed to update notifications:", error),
    });
    inboxRef.current = inbox;
    return () => inbox.stop();
  }, []);

  const handleClearNotif = async () => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return;

    try {
      await inboxRef.current?.clear();
    } catch (error) {
      console.error("Failed to clear notifications:", error);
    }
  };

  const handleLogoutClick = () => {
    if (onLogout) {
      onLogout();
    } else {
      const token = sessionStorage.getItem("cpacToken");
      if (token) void logoutSession(token).catch(() => {});
      sessionStorage.removeItem("cpacToken");
      sessionStorage.removeItem("cpacUserType");
      sessionStorage.removeItem("cpacUser");
      window.location.reload();
    }
  };

  const vendorInfo = getVendorInfo(vendor);
  const displayName = vendorInfo.name || "Campus Cafe";
  const displayEmail = vendorInfo.email || "vendor@campus.edu";
  const profilePhoto = vendorInfo.profilePicture || "";
  const vendorInitials = getNameInitials(displayName);

  return (
    <div className="vendor-topbar-actions">
      <div className="notification-wrapper" ref={notifRef}>
        <button
          className={`vendor-notification${isNotifOpen ? " active" : ""}`}
          type="button"
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
          onClick={() => {
            setIsNotifOpen(!isNotifOpen);
            setIsProfileOpen(false);
          }}
        >
          <Icon type="bell" />
          {unreadCount > 0 && <span className="notification-unread-count">{unreadCount}</span>}
        </button>

        {isNotifOpen && (
          <div className="notification-dropdown">
            <div className="dropdown-header">
              <h3>Notifications</h3>

              {notifications.length > 0 && (
                <button
                  className="clear-btn"
                  type="button"
                  onClick={handleClearNotif}
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="notification-list">
              {notifications.length > 0 ? (
                notifications.map((notif) => (
                  <div key={notif._id} className="notification-item" data-notification-id={notif.isRead !== true ? notif._id : undefined}>
                    <p>{notif.text}</p>

                    <span className="notif-time">
                      {new Date(notif.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))
              ) : (
                <div className="notification-empty">No new notifications</div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="profile-wrapper" ref={profileRef}>
        <div
          className="profile-trigger-area"
          onClick={() => {
            setIsProfileOpen(!isProfileOpen);
            setIsNotifOpen(false);
          }}
        >
          <div className="vendor-user-summary">
            <strong>{displayName}</strong>
            <span>{displayEmail}</span>
          </div>

          <span className="vendor-avatar">
            {profilePhoto ? (
              <img src={profilePhoto} alt={`${displayName} profile`} />
            ) : (
              vendorInitials
            )}
          </span>
        </div>

        {isProfileOpen && (
          <div className="profile-dropdown">
            <div className="profile-dropdown-info">
              <span className="profile-dropdown-avatar">
                {profilePhoto ? (
                  <img src={profilePhoto} alt={`${displayName} profile`} />
                ) : (
                  vendorInitials
                )}
              </span>

              <strong>{displayName}</strong>

              <span className="email">{displayEmail}</span>

              <span className="badge" style={{ textTransform: "capitalize" }}>
                Vendor Account
              </span>
            </div>

            <div className="profile-dropdown-actions">
              <button
                className="logout-btn"
                type="button"
                onClick={handleLogoutClick}
              >
                Logout
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function VendorAppbar({ title, vendor = {}, onLogout }) {
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const inboxRef = useRef(null);

  const notifRef = useRef(null);
  const profileRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(event) {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setIsNotifOpen(false);
      }

      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setIsProfileOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return undefined;

    const inbox = createNotificationInbox({
      container: notifRef.current,
      load: () => getNotifications(token),
      markRead: ids => markNotificationsRead(token, ids),
      clear: () => clearNotifications(token),
      onChange: data => { setNotifications(data.notifications); setUnreadCount(data.unreadCount); },
      onError: error => console.error("Failed to update notifications:", error),
    });
    inboxRef.current = inbox;
    return () => inbox.stop();
  }, []);

  const handleClearNotif = async () => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return;

    try {
      await inboxRef.current?.clear();
    } catch (error) {
      console.error("Failed to clear notifications:", error);
    }
  };

  const handleLogoutClick = () => {
    if (onLogout) {
      onLogout();
    } else {
      const token = sessionStorage.getItem("cpacToken");
      if (token) void logoutSession(token).catch(() => {});
      sessionStorage.removeItem("cpacToken");
      sessionStorage.removeItem("cpacUserType");
      sessionStorage.removeItem("cpacUser");
      window.location.reload();
    }
  };

  const getVendorInfo = () => {
    if (vendor && (vendor.name || vendor.email)) {
      return {
        name: vendor.name || "Campus Cafe",
        email: vendor.email || "vendor@campus.edu",
        profilePicture: vendor.profilePicture || "",
      };
    }

    try {
      const storedUser = JSON.parse(sessionStorage.getItem("cpacUser") || "{}");

      return {
        name: storedUser.name || "Campus Cafe",
        email: storedUser.email || "vendor@campus.edu",
        profilePicture: storedUser.profilePicture || "",
      };
    } catch {
      return {
        name: "Campus Cafe",
        email: "vendor@campus.edu",
        profilePicture: "",
      };
    }
  };

  const vendorInfo = getVendorInfo(vendor);

  const displayName = vendorInfo.name || "Campus Cafe";
  const displayEmail = vendorInfo.email || "vendor@campus.edu";
  const profilePhoto = vendorInfo.profilePicture || "";
  const vendorInitials = getNameInitials(displayName);

  return (
    <div className="vendor-appbar">
      <div>
        <h2>{title}</h2>
        <p>Thursday, June 18, 2026</p>
      </div>

      <div className="vendor-appbar-actions">
        <div className="notification-wrapper" ref={notifRef}>
          <button
            className={`vendor-notification${isNotifOpen ? " active" : ""}`}
            type="button"
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
            onClick={() => {
              setIsNotifOpen(!isNotifOpen);
              setIsProfileOpen(false);
            }}
          >
            <Icon type="bell" />
            {unreadCount > 0 && <span className="notification-unread-count">{unreadCount}</span>}
          </button>

          {isNotifOpen && (
            <div className="notification-dropdown">
              <div className="dropdown-header">
                <h3>Notifications</h3>

                {notifications.length > 0 && (
                  <button
                    className="clear-btn"
                    type="button"
                    onClick={handleClearNotif}
                  >
                    Clear All
                  </button>
                )}
              </div>

              <div className="notification-list">
                {notifications.length > 0 ? (
                  notifications.map((notif) => (
                    <div
                      key={notif._id}
                      className="notification-item"
                      data-notification-id={notif.isRead !== true ? notif._id : undefined}
                    >
                      <p>{notif.text}</p>

                      <span className="notif-time">
                        {new Date(notif.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="notification-empty">
                    No new notifications
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="profile-wrapper" ref={profileRef}>
          <div
            className="profile-trigger-area"
            onClick={() => {
              setIsProfileOpen(!isProfileOpen);
              setIsNotifOpen(false);
            }}
          >
            <div className="vendor-user-summary">
              <strong>{displayName}</strong>
              <span>{displayEmail}</span>
            </div>

            <span className="vendor-avatar">
              {profilePhoto ? (
                <img
                  src={profilePhoto}
                  alt={`${displayName} profile`}
                />
              ) : (
                vendorInitials
              )}
            </span>
          </div>

          {isProfileOpen && (
            <div className="profile-dropdown">
              <div className="profile-dropdown-info">
                <span className="profile-dropdown-avatar">
                  {profilePhoto ? (
                    <img
                      src={profilePhoto}
                      alt={`${displayName} profile`}
                    />
                  ) : (
                    vendorInitials
                  )}
                </span>

                <strong>{displayName}</strong>

                <span className="email">
                  {displayEmail}
                </span>

                <span
                  className="badge"
                  style={{ textTransform: "capitalize" }}
                >
                  Vendor Account
                </span>
              </div>

              <div className="profile-dropdown-actions">
                <button
                  className="logout-btn"
                  type="button"
                  onClick={handleLogoutClick}
                >
                  Logout
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default VendorAppbar;