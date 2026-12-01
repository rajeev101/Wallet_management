import { useState, useEffect, useRef } from "react";
import { Icon } from "./StudentIcon";
import { clearNotifications, getNotifications, markNotificationsRead, logoutSession } from "../api/auth";
import { createNotificationInbox } from "../../../shared/notificationInbox";

function StudentHeader({
  title,
  dateText = "Wednesday, June 17, 2026",
  student,
  onLogout,
  showSearch = false,
  rightOnly = false,
}) {
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const inboxRef = useRef(null);

  const notifRef = useRef(null);
  const profileRef = useRef(null);

  // Close dropdowns on clicking outside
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

  // Safe evaluation of student details
  const getStudentInfo = () => {
    try {
      const storedUser = JSON.parse(sessionStorage.getItem("cpacUser") || "{}");
      const mergedUser = { ...(student || {}), ...storedUser };

      if (mergedUser && (mergedUser.name || storedUser.name)) {
        return {
          name: mergedUser.name || "Student",
          email: mergedUser.email || "student@lsp.com",
          accountType: mergedUser.accountType || "student",
          profilePicture: mergedUser.profilePicture || "",
          walletBalance: mergedUser.walletBalance || 0,
        };
      }
    } catch {
      // fall through to default below
    }

    return {
      name: student?.name || "Student",
      email: student?.email || "student@lsp.com",
      accountType: student?.accountType || "student",
      profilePicture: student?.profilePicture || "",
      walletBalance: student?.walletBalance || 0,
    };
  };

  const user = getStudentInfo();
  const displayName = user.name || "Student";

  const userSection = (
    <div className="history-profile">
      {showSearch && (
        <label className="compact-search">
          <Icon type="search" />
          <input type="search" placeholder="Search..." />
        </label>
      )}

      <div className="notification-wrapper" ref={notifRef}>
        <button
          className={`notification-button${isNotifOpen ? " active" : ""}`}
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
                <button className="clear-btn" type="button" onClick={handleClearNotif}>
                  Clear All
                </button>
              )}
            </div>
            <div className="notification-list">
              {notifications.length > 0 ? (
                notifications.map((notif) => (
                  <div key={notif._id} className="notification-item" data-notification-id={notif.isRead !== true ? notif._id : undefined}>
                    <p>{notif.text}</p>
                    <span className="notif-time">{new Date(notif.createdAt).toLocaleString()}</span>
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
          <div className="profile-summary">
            <strong>{displayName}</strong>
            <span style={{ textTransform: "capitalize" }}>{user.accountType || "Student"}</span>
          </div>
          <span className="profile-avatar">
            {user.profilePicture ? <img src={user.profilePicture} alt={`${displayName} avatar`} /> : <Icon type="user" />}
          </span>
        </div>

        {isProfileOpen && (
          <div className="profile-dropdown">
            <div className="profile-dropdown-info">
              <span className="profile-dropdown-avatar">
                {user.profilePicture ? (
                  <img src={user.profilePicture} alt={`${displayName} avatar`} />
                ) : (
                  displayName.charAt(0).toUpperCase()
                )}
              </span>
              <strong>{displayName}</strong>
              <span className="email">{user.email || "student@lsp.com"}</span>
              <span className="badge" style={{ textTransform: "capitalize" }}>
                {user.accountType || "student"} Account
              </span>
            </div>
            <div className="profile-dropdown-balance">
              <span>Wallet Balance</span>
              <strong>₹{Number(user.walletBalance || 0).toFixed(2)}</strong>
            </div>
            <div className="profile-dropdown-actions">
              <button className="logout-btn" type="button" onClick={handleLogoutClick}>
                Logout
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (rightOnly) {
    return userSection;
  }

  return (
    <div className="history-appbar">
      <div>
        <h2>{title}</h2>
        <p>{dateText}</p>
      </div>
      {userSection}
    </div>
  );
}

export default StudentHeader;
