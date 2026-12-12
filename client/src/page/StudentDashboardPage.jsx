import { useState, useEffect } from "react";
import StudentAddMoneyPage from "./StudentAddMoneyPage";
import StudentProfilePage from "./StudentProfilePage";
import StudentScanPayPage from "./StudentScanPayPage";
import StudentTransactionsPage from "./StudentTransactionsPage";
import StudentHeader from "./StudentHeader";
import { Icon } from "./StudentIcon";
import { getProfile, getMyTransactions, logoutSession } from "../api/auth";
import Logo from "../components/common/Logo";
import formatStudentAmount from "./studentAmountFormatter";

const STUDENT_VIEWS = ["dashboard", "scan", "transactions", "addMoney", "profile"];

const getStoredStudent = () => {
  try {
    const storedUser = JSON.parse(sessionStorage.getItem("cpacUser") || "{}");

    return {
      id: storedUser._id || storedUser.id || "",
      name: storedUser.name || "",
      email: storedUser.email || "",
      phone: storedUser.phone || "",
      accountType: storedUser.accountType || "student",
      student_id: storedUser.student_id || "",
      samagra_id: storedUser.samagra_id || "",
      walletBalance: storedUser.walletBalance || 0,
      accountVerificationStatus: storedUser.accountVerificationStatus || "unverified",
    };
  } catch {
    return {
      id: "",
      name: "",
      email: "",
      phone: "",
      accountType: "student",
    };
  }
};

function StatDetailModal({ type, onClose }) {
  const hasToken = Boolean(sessionStorage.getItem("cpacToken"));
  const [loading, setLoading] = useState(hasToken);
  const [error, setError] = useState(() => (hasToken ? "" : "Session expired. Please log in again."));
  const [transactions, setTransactions] = useState([]);

  useEffect(() => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) {
      return;
    }
    getMyTransactions(token)
      .then((data) => {
        if (data.success) {
          setTransactions(data.transactions || []);
        } else {
          setError(data.message || "Failed to fetch transactions");
        }
      })
      .catch((err) => {
        setError(err.message || "An error occurred while fetching transactions");
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  const currentMonthTxns = transactions.filter((t) => {
    const d = new Date(t.createdAt);
    return d.getFullYear() === currentYear && d.getMonth() === currentMonth;
  });

  const getAddedBy = (t) => {
    if (t.createdBy) {
      return t.createdBy.name || (t.createdBy.accountType === "admin" ? "Admin" : "System");
    }
    return t.status === "completed" ? "Admin" : "System";
  };

  const renderContent = () => {
    if (loading) {
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "40px 0", color: "#7c8497" }}>
          <div className="spinner" style={{ width: "32px", height: "32px", border: "3px solid rgba(99, 102, 241, 0.15)", borderTopColor: "#6366f1", borderRadius: "50%", animation: "spin 1s linear infinite", marginBottom: "12px" }}></div>
          <span>Loading transactions...</span>
          <style>{`
            @keyframes spin {
              0% { transform: rotate(0deg); }
              100% { transform: rotate(360deg); }
            }
          `}</style>
        </div>
      );
    }

    if (error) {
      return (
        <div style={{ color: "#ef4444", padding: "20px", background: "#fef2f2", borderRadius: "8px", border: "1px solid #fee2e2", margin: "10px 0", textAlign: "center" }}>
          <strong>Error:</strong> {error}
        </div>
      );
    }

    if (type === "spend") {
      const spendTxns = currentMonthTxns.filter((t) => t.type === "payment");
      const totalSpend = spendTxns.reduce((sum, t) => sum + (t.status !== "failed" ? t.amount : 0), 0);

      return (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", background: "#f8f9fb", padding: "16px", borderRadius: "10px", marginBottom: "20px" }}>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Total Monthly Spend</span>
              <strong style={{ fontSize: "1.5rem", color: "#1a1d2e", fontWeight: "600" }}>{formatStudentAmount(totalSpend)}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Transactions</span>
              <strong style={{ fontSize: "1.5rem", color: "#1a1d2e", fontWeight: "600" }}>{spendTxns.length}</strong>
            </div>
          </div>

          <h3 style={{ fontSize: "0.95rem", fontWeight: "600", color: "#1a1d2e", marginBottom: "12px" }}>Transactions List</h3>
          
          {spendTxns.length === 0 ? (
            <div style={{ textAlign: "center", padding: "32px 0", color: "#7c8497" }}>
              No spend transactions found for the current month.
            </div>
          ) : (
            <div style={{ overflowX: "auto", border: "1px solid rgba(0,0,0,0.06)", borderRadius: "8px", background: "#ffffff" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "0.85rem" }}>
                <thead>
                  <tr style={{ background: "#f8f9fb" }}>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Date & Time</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Vendor</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Amount</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>ID</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {spendTxns.map((t) => {
                    const d = new Date(t.createdAt);
                    const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
                    const timeStr = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
                    return (
                      <tr key={t._id} style={{ borderTop: "1px solid rgba(0,0,0,0.04)" }}>
                        <td style={{ padding: "12px 14px", color: "#374151" }}>
                          {dateStr}
                          <span style={{ display: "block", fontSize: "0.75rem", color: "#9ca3b4", marginTop: "2px" }}>{timeStr}</span>
                        </td>
                        <td style={{ padding: "12px 14px", color: "#1a1d2e", fontWeight: "500" }}>{t.vendor?.name || "Campus Vendor"}</td>
                        <td style={{ padding: "12px 14px", color: "#ef4444", fontWeight: "600" }}>{formatStudentAmount(Number(t.amount || 0), { includeSign: true, negative: true })}</td>
                        <td style={{ padding: "12px 14px", color: "#7c8497", fontSize: "0.75rem" }}>{t._id}</td>
                        <td style={{ padding: "12px 14px" }}>
                          <span style={{ 
                            padding: "4px 8px", 
                            borderRadius: "12px", 
                            fontSize: "0.75rem", 
                            fontWeight: "500",
                            background: t.status === "completed" ? "#ecfdf5" : t.status === "pending" ? "#fffbeb" : "#fef2f2",
                            color: t.status === "completed" ? "#10b981" : t.status === "pending" ? "#d97706" : "#ef4444"
                          }}>
                            {t.status ? t.status.charAt(0).toUpperCase() + t.status.slice(1) : "Completed"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }

    if (type === "add") {
      const addTxns = currentMonthTxns.filter((t) => t.type === "wallet_topup");
      const totalAdded = addTxns.reduce((sum, t) => sum + (t.status === "completed" ? t.amount : 0), 0);

      return (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", background: "#f8f9fb", padding: "16px", borderRadius: "10px", marginBottom: "20px" }}>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Total Added This Month</span>
              <strong style={{ fontSize: "1.5rem", color: "#1a1d2e", fontWeight: "600" }}>{formatStudentAmount(totalAdded)}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Top-ups</span>
              <strong style={{ fontSize: "1.5rem", color: "#1a1d2e", fontWeight: "600" }}>{addTxns.length}</strong>
            </div>
          </div>

          <h3 style={{ fontSize: "0.95rem", fontWeight: "600", color: "#1a1d2e", marginBottom: "12px" }}>Top-up Request History</h3>

          {addTxns.length === 0 ? (
            <div style={{ textAlign: "center", padding: "32px 0", color: "#7c8497" }}>
              No wallet top-up transactions found for the current month.
            </div>
          ) : (
            <div style={{ overflowX: "auto", border: "1px solid rgba(0,0,0,0.06)", borderRadius: "8px", background: "#ffffff" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "0.85rem" }}>
                <thead>
                  <tr style={{ background: "#f8f9fb" }}>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Date & Time</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Amount</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Added By</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>ID</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {addTxns.map((t) => {
                    const d = new Date(t.createdAt);
                    const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
                    const timeStr = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
                    return (
                      <tr key={t._id} style={{ borderTop: "1px solid rgba(0,0,0,0.04)" }}>
                        <td style={{ padding: "12px 14px", color: "#374151" }}>
                          {dateStr}
                          <span style={{ display: "block", fontSize: "0.75rem", color: "#9ca3b4", marginTop: "2px" }}>{timeStr}</span>
                        </td>
                        <td style={{ padding: "12px 14px", color: "#10b981", fontWeight: "600" }}>{formatStudentAmount(Number(t.amount || 0), { includeSign: true })}</td>
                        <td style={{ padding: "12px 14px", color: "#374151" }}>{getAddedBy(t)}</td>
                        <td style={{ padding: "12px 14px", color: "#7c8497", fontSize: "0.75rem" }}>{t._id}</td>
                        <td style={{ padding: "12px 14px" }}>
                          <span style={{ 
                            padding: "4px 8px", 
                            borderRadius: "12px", 
                            fontSize: "0.75rem", 
                            fontWeight: "500",
                            background: t.status === "completed" ? "#ecfdf5" : t.status === "pending" ? "#fffbeb" : "#fef2f2",
                            color: t.status === "completed" ? "#10b981" : t.status === "pending" ? "#d97706" : "#ef4444"
                          }}>
                            {t.status ? t.status.charAt(0).toUpperCase() + t.status.slice(1) : "Completed"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }

    if (type === "avg") {
      const spendTxns = currentMonthTxns.filter((t) => t.type === "payment" && t.status === "completed");
      const totalSpend = spendTxns.reduce((sum, t) => sum + t.amount, 0);
      const totalCount = spendTxns.length;
      const avgSpend = totalCount > 0 ? totalSpend / totalCount : 0;
      const highest = totalCount > 0 ? Math.max(...spendTxns.map((t) => t.amount)) : 0;
      const lowest = totalCount > 0 ? Math.min(...spendTxns.map((t) => t.amount)) : 0;

      return (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", background: "#f8f9fb", padding: "16px", borderRadius: "10px", marginBottom: "20px" }}>
            <div style={{ gridColumn: "1 / -1" }}>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Average Transaction Amount</span>
              <strong style={{ fontSize: "1.75rem", color: "#6366f1", fontWeight: "600" }}>{formatStudentAmount(avgSpend)}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Total Spend</span>
              <strong style={{ fontSize: "1.2rem", color: "#1a1d2e", fontWeight: "600" }}>{formatStudentAmount(totalSpend)}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Total Transactions</span>
              <strong style={{ fontSize: "1.2rem", color: "#1a1d2e", fontWeight: "600" }}>{totalCount}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Highest Transaction</span>
              <strong style={{ fontSize: "1.2rem", color: "#10b981", fontWeight: "600" }}>{formatStudentAmount(highest)}</strong>
            </div>
            <div>
              <span style={{ fontSize: "0.8rem", color: "#7c8497", textTransform: "uppercase", fontWeight: "500", display: "block" }}>Lowest Transaction</span>
              <strong style={{ fontSize: "1.2rem", color: "#ef4444", fontWeight: "600" }}>{formatStudentAmount(lowest)}</strong>
            </div>
          </div>

          <h3 style={{ fontSize: "0.95rem", fontWeight: "600", color: "#1a1d2e", marginBottom: "12px" }}>Transactions Used in Calculation</h3>

          {spendTxns.length === 0 ? (
            <div style={{ textAlign: "center", padding: "32px 0", color: "#7c8497" }}>
              No completed payments found for the current month.
            </div>
          ) : (
            <div style={{ overflowX: "auto", border: "1px solid rgba(0,0,0,0.06)", borderRadius: "8px", background: "#ffffff" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "0.85rem" }}>
                <thead>
                  <tr style={{ background: "#f8f9fb" }}>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Date & Time</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Vendor</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>Amount</th>
                    <th style={{ padding: "10px 14px", fontWeight: "500", color: "#7c8497", textTransform: "uppercase", fontSize: "0.7rem" }}>ID</th>
                  </tr>
                </thead>
                <tbody>
                  {spendTxns.map((t) => {
                    const d = new Date(t.createdAt);
                    const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
                    const timeStr = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
                    return (
                      <tr key={t._id} style={{ borderTop: "1px solid rgba(0,0,0,0.04)" }}>
                        <td style={{ padding: "12px 14px", color: "#374151" }}>
                          {dateStr}
                          <span style={{ display: "block", fontSize: "0.75rem", color: "#9ca3b4", marginTop: "2px" }}>{timeStr}</span>
                        </td>
                        <td style={{ padding: "12px 14px", color: "#1a1d2e", fontWeight: "500" }}>{t.vendor?.name || "Campus Vendor"}</td>
                        <td style={{ padding: "12px 14px", color: "#ef4444", fontWeight: "600" }}>{formatStudentAmount(Number(t.amount || 0), { includeSign: true, negative: true })}</td>
                        <td style={{ padding: "12px 14px", color: "#7c8497", fontSize: "0.75rem" }}>{t._id}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    }
  };

  const getTitle = () => {
    if (type === "spend") return "This Month Spend Details";
    if (type === "add") return "Add This Month Details";
    if (type === "avg") return "Average Transaction Analytics";
    return "Details";
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        background: "#ffffff",
        borderRadius: "12px",
        border: "1px solid rgba(0, 0, 0, 0.06)",
        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.04)",
        overflow: "hidden"
      }}
      onClick={onClose}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          borderBottom: "1px solid rgba(0,0,0,0.06)",
          padding: "20px 24px",
          background: "#ffffff",
          position: "sticky",
          top: 0,
          zIndex: 5
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 style={{ fontSize: "1.15rem", fontWeight: "600", color: "#1a1d2e", margin: 0 }}>{getTitle()}</h2>
        <button
          onClick={onClose}
          style={{ border: 0, background: "transparent", fontSize: "1.5rem", cursor: "pointer", color: "#7c8497", padding: "0 4px", display: "flex", alignItems: "center" }}
          type="button"
        >
          &times;
        </button>
      </div>
      <div style={{ overflowY: "auto", flex: 1, padding: "24px", maxHeight: "calc(100vh - 80px - 80px)" }}>
        {renderContent()}
      </div>
    </div>
  );
}

// Shared wallet dashboard: the Student default retains its existing views and URLs.
function StudentDashboardPage({ setPage, role = "student" }) {
  const roleLabel = role === "customer" ? "Customer" : "Student";
  const viewKey = role === "customer" ? "customerView" : "studentView";
  const [activeView, setActiveView] = useState(() =>
    STUDENT_VIEWS.includes(window.history.state?.[viewKey])
      ? window.history.state[viewKey]
      : "dashboard"
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [student, setStudent] = useState(getStoredStudent);
  const [activeModal, setActiveModal] = useState(null);

  const fetchLatestProfile = () => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return;
    getProfile(token)
      .then((data) => {
        if (data.success && data.user) {
          const safeUser = { ...data.user };
          delete safeUser.password;
          sessionStorage.setItem("cpacUser", JSON.stringify(safeUser));
          setStudent({
            id: safeUser._id || safeUser.id || "",
            name: safeUser.name || "",
            email: safeUser.email || "",
            phone: safeUser.phone || "",
            accountType: safeUser.accountType || "student",
            student_id: safeUser.student_id || "",
            samagra_id: safeUser.samagra_id || "",
            walletBalance: safeUser.walletBalance || 0,
            accountVerificationStatus: safeUser.accountVerificationStatus || "unverified",
          });
        }
      })
      .catch((err) => console.error("Failed to fetch profile in dashboard:", err));
  };

  const [rawTransactions, setRawTransactions] = useState([]);

  const fetchRecentTransactions = () => {
    const token = sessionStorage.getItem("cpacToken");
    if (!token) return;
    getMyTransactions(token)
      .then((data) => {
        if (data.success) {
          setRawTransactions(data.transactions || []);
        }
      })
      .catch((err) => console.error("Failed to fetch transactions in dashboard:", err));
  };

  useEffect(() => {
    fetchLatestProfile();
    fetchRecentTransactions();
  }, [activeView]);

  useEffect(() => {
    if (activeView !== "dashboard" && activeModal) {
      setActiveModal(null);
    }
  }, [activeView, activeModal]);

  const formattedTransactions = rawTransactions.slice(0, 5).map((t) => {
    const isTopup = t.type === "wallet_topup";

    const isRefund = t.type === "refund";

    const isPayment = t.type === "payment";
    
    const currentUserId = student.id || student._id;

    let amountStr = "";
    if (isTopup) {
      amountStr = formatStudentAmount(Number(t.amount || 0), { includeSign: true });
    } else if (isPayment) {
      const payer = t.accountHolder || t.student || t.customer;
      if (payer?._id === currentUserId || payer === currentUserId) {
        amountStr = formatStudentAmount(Number(t.amount || 0), { includeSign: true, negative: true });
      } else {
        amountStr = formatStudentAmount(Number(t.amount || 0), { includeSign: true });
      }
    } else if (isRefund) {
      amountStr = formatStudentAmount(Number(t.amount || 0), { includeSign: true });
    }

    let displayDesc = "";
    if (isTopup) {
      displayDesc = t.description || "Wallet Recharge";
    } else if (isPayment) {
      displayDesc = t.vendor?.name || "Campus Vendor";
    } else if (isRefund) {
      displayDesc = t.description || "Refund";
    }

    const d = new Date(t.createdAt);
    const dateStr = d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    const timeStr = d.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });

    return {
      id: t._id,
      vendor: displayDesc,
      amount: amountStr,
      date: dateStr,
      time: timeStr,
      status: t.status ? t.status.charAt(0).toUpperCase() + t.status.slice(1) : "Completed",
    };
  });

  // Calculate statistics for the dashboard cards dynamically
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  const currentMonthTxns = rawTransactions.filter((t) => {
    const d = new Date(t.createdAt);
    return d.getFullYear() === currentYear && d.getMonth() === currentMonth;
  });

  const currentMonthPayments = currentMonthTxns.filter((t) => t.type === "payment" && t.status === "completed");
  const currentMonthTopups = currentMonthTxns.filter((t) => t.type === "wallet_topup" && t.status === "completed");

  const totalSpent = currentMonthPayments.reduce((sum, t) => sum + t.amount, 0);
  const spentCount = currentMonthPayments.length;

  const totalAdded = currentMonthTopups.reduce((sum, t) => sum + t.amount, 0);
  const addedCount = currentMonthTopups.length;

  const avgTransaction = spentCount > 0 ? totalSpent / spentCount : 0;

  const handleExit = () => {
    const token = sessionStorage.getItem("cpacToken");
    if (token) void logoutSession(token).catch(() => {});
    sessionStorage.removeItem("cpacToken");
    sessionStorage.removeItem("cpacUserType");
    sessionStorage.removeItem("cpacUser");
    setPage(role === "customer" ? "customer-login" : "login");
  };

  useEffect(() => {
    if (!mobileNavOpen) return undefined;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setMobileNavOpen(false);
    };
    const handleResize = () => {
      if (!window.matchMedia("(max-width: 900px)").matches) setMobileNavOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
    };
  }, [mobileNavOpen]);

  const changeView = (view) => {
    if (!STUDENT_VIEWS.includes(view) || view === activeView) {
      setMobileNavOpen(false);
      return;
    }
    window.history.pushState(
      { ...(window.history.state || {}), [viewKey]: view },
      "",
      window.location.href
    );
    setActiveView(view);
    setActiveModal(null);
    setMobileNavOpen(false);
  };

  useEffect(() => {
    const handleStudentViewPopState = (event) => {
      const view = event.state?.[viewKey];
      if (STUDENT_VIEWS.includes(view)) {
        setActiveView(view);
      } else {
        setActiveView("dashboard");
      }
      setActiveModal(null);
      setMobileNavOpen(false);
    };

    window.addEventListener("popstate", handleStudentViewPopState);
    return () => window.removeEventListener("popstate", handleStudentViewPopState);
  }, [viewKey]);
  const showDashboard = () => changeView("dashboard");
  const showScanner = () => changeView("scan");
  const showTransactions = () => changeView("transactions");
  const showAddMoney = () => changeView("addMoney");
  const showProfile = () => changeView("profile");

  const pageCopy = {
    dashboard: [`${roleLabel} Dashboard`, `${roleLabel} wallet and payment interface`],
    scan: ["Scan to Pay", "QR code scanner for quick payments"],
    transactions: ["Transaction History", "View all past transactions"],
    addMoney: ["Add Money Request", "Request wallet balance top-up"],
    profile: [`${roleLabel} Profile`, "Manage your personal information"],
  };

  const [pageTitle, pageSubtitle] = pageCopy[activeView] || pageCopy.dashboard;

  return (
    <div className="student-dashboard-page">
      <header className="student-topbar">
        <div>
          <h1>{pageTitle}</h1>
          <p>{pageSubtitle}</p>
        </div>
        <button
          className="mobile-nav-toggle"
          type="button"
          aria-label={mobileNavOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={mobileNavOpen}
          aria-controls="student-dashboard-sidebar"
          onClick={() => setMobileNavOpen((open) => !open)}
        >
          <span aria-hidden="true">☰</span>
          <span>Menu</span>
        </button>
        <StudentHeader student={student} onLogout={handleExit} rightOnly />
      </header>

      <div className="student-shell">
        {mobileNavOpen && (
          <button
            className="mobile-sidebar-backdrop"
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
          />
        )}
        <aside
          className={`student-sidebar${mobileNavOpen ? " mobile-open" : ""}`}
          id="student-dashboard-sidebar"
          aria-label={`${roleLabel} navigation`}
        >
          <button
            className="mobile-sidebar-close"
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
          >
            <span aria-hidden="true">×</span>
          </button>
          <div>
            <div className="student-brand">
              <Logo subtitle={`${roleLabel} Panel`} />
            </div>

            <nav className="student-nav" aria-label={`${roleLabel} dashboard navigation`}>
              <button
                className={activeView === "dashboard" ? "active" : ""}
                type="button"
                onClick={showDashboard}
              >
                <Icon type="dashboard" />
                Dashboard
              </button>
              <button
                className={activeView === "scan" ? "active" : ""}
                type="button"
                onClick={showScanner}
              >
                <Icon type="wallet" />
                Scan to Pay
              </button>
              <button
                className={activeView === "transactions" ? "active" : ""}
                type="button"
                onClick={showTransactions}
              >
                <Icon type="swap" />
                Transactions
              </button>
              <button
                className={activeView === "addMoney" ? "active" : ""}
                type="button"
                onClick={showAddMoney}
              >
                <Icon type="wallet" />
                Add Money
              </button>
              <button
                className={activeView === "profile" ? "active" : ""}
                type="button"
                onClick={showProfile}
              >
                <Icon type="settings" />
                Profile
              </button>
            </nav>
          </div>

          <button className="student-logout" type="button" onClick={handleExit}>
            <Icon type="logout" />
            Logout
          </button>
        </aside>

        <main className={activeView === "profile" ? "student-content student-profile-content" : "student-content"}>
          {activeView === "dashboard" && !activeModal && (
            <>
              <section className="balance-panel" aria-label="Wallet balance">
                <div className="balance-copy">
                <div>
                  <p>Available Balance</p>
                  <strong>{formatStudentAmount(Number(student.walletBalance || 0))}</strong>
                  <svg className="balance-chip" role="img" aria-label="Payment card chip" viewBox="0 0 56 40">
                    <defs>
                      <linearGradient id="balance-chip-gold" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor="#FFF3A6" />
                        <stop offset="0.48" stopColor="#F6C94C" />
                        <stop offset="1" stopColor="#D99220" />
                      </linearGradient>
                    </defs>
                    <rect x="1" y="1" width="54" height="38" rx="8" fill="url(#balance-chip-gold)" stroke="#FFF0A0" strokeWidth="2" />
                    <path d="M19 2v10l-7 6v5l7 5v10M37 2v10l7 6v5l-7 5v10M2 18h10m-10 5h10m32-5h10m-10 5h10M19 12h18v16H19z" fill="none" stroke="#D99A2B" strokeWidth="1.8" strokeLinejoin="round" />
                    <path d="M20 13h16v14H20z" fill="rgba(255,248,198,.28)" stroke="rgba(255,255,255,.62)" strokeWidth="1" />
                  </svg>
                </div>
                </div>
                <svg className="contactless-icon" role="img" aria-label="Contactless payment" viewBox="0 0 48 48">
                  <path d="M11 17a10 10 0 0 1 0 14" />
                  <path d="M20 11a19 19 0 0 1 0 26" />
                  <path d="M29 6a27 27 0 0 1 0 36" />
                </svg>
                <div className="wallet-art" aria-hidden="true">
                  <span className="wallet-orbit wallet-orbit-one" />
                  <span className="wallet-orbit wallet-orbit-two" />
                  <span className="rupee-coin coin-one">₹</span>
                  <span className="rupee-coin coin-two">₹</span>
                  <span className="rupee-coin coin-three">₹</span>
                  <span className="wallet-illustration">
                    <span className="wallet-opening" />
                    <span className="wallet-flap" />
                    <span className="wallet-pocket" />
                    <span className="wallet-clasp" />
                  </span>
                </div>
                <div className="balance-actions">
                  <button className="scan-button" type="button" onClick={showScanner}>
                    <Icon type="qr" />
                    Scan to Pay
                    <svg className="balance-action-arrow" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                  </button>
                  <button className="add-button" type="button" onClick={showAddMoney}>
                    <Icon type="plus" />
                    Add Money
                    <svg className="balance-action-arrow" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                  </button>
                </div>
              </section>

              <article className="mapa-promo-card" aria-label="Explore MA-PA: Shop, Order, Services, and More">
                <svg className="mapa-promo-bag" aria-hidden="true" viewBox="0 0 72 72">
                  <defs>
                    <linearGradient id="mapa-bag-gradient" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0" stopColor="#7B2CFF" />
                      <stop offset="0.48" stopColor="#F000D8" />
                      <stop offset="1" stopColor="#FF8A00" />
                    </linearGradient>
                    <linearGradient id="mapa-handle-gradient" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0" stopColor="#7A27FF" />
                      <stop offset="1" stopColor="#E000D8" />
                    </linearGradient>
                  </defs>
                  <path d="M23 27v-7a13 13 0 0 1 26 0v7" fill="none" stroke="url(#mapa-handle-gradient)" strokeWidth="5" strokeLinecap="round" />
                  <path d="M14 27h44l5 34a5 5 0 0 1-5 6H14a5 5 0 0 1-5-6l5-34Z" fill="url(#mapa-bag-gradient)" />
                  <path d="M17 32h37l-4 29H13l4-29Z" fill="rgba(255,255,255,.16)" />
                  <path d="M19 29h5v5h-5zm29 0h5v5h-5z" fill="#FFD34F" />
                </svg>
                <span className="mapa-promo-divider" aria-hidden="true" />
                <span className="mapa-promo-copy">
                  <strong>Explore MA-PA</strong>
                  <span>Shop • Order • Services • More</span>
                </span>
                <span className="mapa-promo-arrow" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </span>
              </article>

              <section className="stats-grid" aria-label="Wallet statistics">
                <article 
                  className="stat-card" 
                  style={{ cursor: "pointer" }} 
                  onClick={() => setActiveModal("spend")}
                >
                  <div>
                    <p>This Month Spent</p>
                    <strong>{formatStudentAmount(totalSpent)}</strong>
                    <span>{spentCount} transactions</span>
                  </div>
                  <span className="stat-icon spent"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 19V11M12 19V5M19 19V9" /></svg></span>
                </article>
                <article 
                  className="stat-card" 
                  style={{ cursor: "pointer" }} 
                  onClick={() => setActiveModal("add")}
                >
                  <div>
                    <p>Added This Month</p>
                    <strong>{formatStudentAmount(totalAdded)}</strong>
                    <span>{addedCount} recharges</span>
                  </div>
                  <span className="stat-icon added"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg></span>
                </article>
                <article 
                  className="stat-card" 
                  style={{ cursor: "pointer" }} 
                  onClick={() => setActiveModal("avg")}
                >
                  <div>
                    <p>Avg. Transaction</p>
                    <strong>{formatStudentAmount(avgTransaction)}</strong>
                    <span>This month</span>
                  </div>
                  <span className="stat-icon average"><Icon type="clock" /></span>
                </article>
              </section>

              <section className="transactions-section">
                <div className="section-heading">
                  <h2>Recent Transactions</h2>
                  <button type="button" onClick={showTransactions}>View All</button>
                </div>

                <div className="transactions-table">
                  <table>
                    <thead>
                      <tr>
                        <th>Transaction ID</th>
                        <th>Vendor/Description</th>
                        <th>Amount</th>
                        <th>Date</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {formattedTransactions.length ? (
                        formattedTransactions.map((transaction) => (
                          <tr key={transaction.id}>
                            <td>{transaction.id}</td>
                            <td>{transaction.vendor}</td>
                            <td className={transaction.amount.startsWith("+") ? "positive" : ""}>
                              {transaction.amount}
                            </td>
                            <td>
                              {transaction.date}
                              <span>{transaction.time}</span>
                            </td>
                            <td>{transaction.status}</td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan="5" style={{ textAlign: "center", color: "#7c8497", padding: "16px 0" }}>
                            No recent transactions found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {activeView === "scan" && <StudentScanPayPage student={student} refreshProfile={fetchLatestProfile} />}
          {activeView === "transactions" && (
            <StudentTransactionsPage
              student={student}
              onLogout={handleExit}
            />
          )}
          {activeView === "addMoney" && (
            <StudentAddMoneyPage
              student={student}
              onLogout={handleExit}
              refreshProfile={fetchLatestProfile}
            />
          )}
          {activeView === "profile" && (
            <StudentProfilePage
              initialStudent={student}
              onProfileChange={setStudent}
            />
          )}

          {activeView === "dashboard" && activeModal && (
            <div style={{ height: "100%", overflow: "hidden" }}>
              <StatDetailModal
                type={activeModal}
                onClose={() => setActiveModal(null)}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

 
export default StudentDashboardPage;
