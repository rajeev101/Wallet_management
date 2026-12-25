import { useCallback, useEffect, useRef, useState } from "react";
import {
  activateVendor,
  getAdminStats,
  getAdminStudents,
  getAdminCustomers,
  createAdminCustomer,
  deleteAdminCustomer,
  verifyAccount,
  getAdminTransactions,
  getAdminVendors,
  deactivateVendor,
  getAdminWalletRequests,
  updateWalletRequestStatus,
  getNotifications,
  markNotificationsRead,
  clearNotifications,
} from "../api/admin";
import { getProfile, updateProfile, logoutSession } from "../api/auth";
import Logo from "../components/common/Logo";
import VendorCreateDialog from "../components/common/VendorCreateDialog";
import DeviceManagementSection from "../components/common/DeviceManagementSection";
import ExploreManagement from "../components/common/ExploreManagement";
import OrderManagement from "../components/common/OrderManagement";
import OrderProcessing from "../components/common/OrderProcessing";
import { orderApiEnabled } from "../api/admin";
import { createNotificationInbox } from "../../../shared/notificationInbox";

const formatNumber = (value) => new Intl.NumberFormat("en-US").format(Number(value || 0));
const formatMoney = (value) => `₹${formatNumber(Math.round(Number(value || 0)))}`;
const downloadBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};
const escapeSpreadsheetCell = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const getDateStamp = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const sanitizeFileNamePart = (value) => String(value || "Student").trim().replace(/[^a-z0-9_-]+/gi, "_");
const getCrcTable = () => {
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
};
const crcTable = getCrcTable();
const getCrc32 = (bytes) => {
  let crc = 0xffffffff;
  bytes.forEach((byte) => {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  });
  return (crc ^ 0xffffffff) >>> 0;
};
const writeUint16 = (array, value) => {
  array.push(value & 0xff, (value >>> 8) & 0xff);
};
const writeUint32 = (array, value) => {
  array.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
};
const textEncoder = new TextEncoder();
const createZipBlob = (files, type) => {
  const output = [];
  const centralDirectory = [];
  let offset = 0;

  files.forEach((file) => {
    const nameBytes = textEncoder.encode(file.name);
    const contentBytes = textEncoder.encode(file.content);
    const crc = getCrc32(contentBytes);

    writeUint32(output, 0x04034b50);
    writeUint16(output, 20);
    writeUint16(output, 0);
    writeUint16(output, 0);
    writeUint16(output, 0);
    writeUint16(output, 0);
    writeUint32(output, crc);
    writeUint32(output, contentBytes.length);
    writeUint32(output, contentBytes.length);
    writeUint16(output, nameBytes.length);
    writeUint16(output, 0);
    output.push(...nameBytes, ...contentBytes);

    writeUint32(centralDirectory, 0x02014b50);
    writeUint16(centralDirectory, 20);
    writeUint16(centralDirectory, 20);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint32(centralDirectory, crc);
    writeUint32(centralDirectory, contentBytes.length);
    writeUint32(centralDirectory, contentBytes.length);
    writeUint16(centralDirectory, nameBytes.length);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint16(centralDirectory, 0);
    writeUint32(centralDirectory, 0);
    writeUint32(centralDirectory, offset);
    centralDirectory.push(...nameBytes);

    offset = output.length;
  });

  const centralDirectoryOffset = output.length;
  output.push(...centralDirectory);
  writeUint32(output, 0x06054b50);
  writeUint16(output, 0);
  writeUint16(output, 0);
  writeUint16(output, files.length);
  writeUint16(output, files.length);
  writeUint32(output, centralDirectory.length);
  writeUint32(output, centralDirectoryOffset);
  writeUint16(output, 0);

  return new Blob([new Uint8Array(output)], { type });
};
const createXlsxBlob = (headers, rows) => {
  const cellReference = (rowIndex, columnIndex) => {
    let column = "";
    let number = columnIndex + 1;
    while (number > 0) {
      const remainder = (number - 1) % 26;
      column = String.fromCharCode(65 + remainder) + column;
      number = Math.floor((number - 1) / 26);
    }
    return `${column}${rowIndex + 1}`;
  };
  const allRows = [headers, ...rows];
  const minimumColumnWidths = {
    "Transaction ID": 30,
    "Student Name": 18,
    "Student Email": 34,
    Amount: 14,
    "Date & Time": 24,
    "Payment Status": 18,
  };
  const getColumnWidth = (header, columnIndex) => {
    const widestValueLength = allRows.reduce((widest, row) => {
      const valueLength = String(row[columnIndex] ?? "").length;
      return Math.max(widest, valueLength);
    }, String(header).length);
    return Math.min(60, Math.max(minimumColumnWidths[header] || 14, widestValueLength + 4));
  };
  const columnWidths = headers
    .map((header, index) => `<col min="${index + 1}" max="${index + 1}" width="${getColumnWidth(header, index)}" customWidth="1"/>`)
    .join("");
  const sheetRows = allRows
    .map((row, rowIndex) => (
      `<row r="${rowIndex + 1}" ht="${rowIndex === 0 ? 24 : 21}" customHeight="1">${headers
        .map((_, columnIndex) => `<c r="${cellReference(rowIndex, columnIndex)}" t="inlineStr" s="${rowIndex === 0 ? 1 : 2}"><is><t>${escapeSpreadsheetCell(row[columnIndex])}</t></is></c>`)
        .join("")}</row>`
    ))
    .join("");
  const lastColumn = cellReference(0, headers.length - 1).replace("1", "");
  const lastRow = allRows.length;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columnWidths}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${lastColumn}${lastRow}"/></worksheet>`;

  return createZipBlob(
    [
      {
        name: "[Content_Types].xml",
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      },
      {
        name: "_rels/.rels",
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      },
      {
        name: "xl/workbook.xml",
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Transactions" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      },
      {
        name: "xl/styles.xml",
        content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF4FB"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFB8C4D6"/></left><right style="thin"><color rgb="FFB8C4D6"/></right><top style="thin"><color rgb="FFB8C4D6"/></top><bottom style="thin"><color rgb="FFB8C4D6"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf fontId="0" fillId="0" borderId="0" xfId="0"/><xf fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf><xf fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf></cellXfs></styleSheet>',
      },
      { name: "xl/worksheets/sheet1.xml", content: sheet },
    ],
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
};
const fallbackTransactions = [
  ["TXN001", "John Doe", "Campus Cafe", "₹12.50", "Completed", "2 mins ago"],
  ["TXN002", "Jane Smith", "Library Store", "₹8.00", "Completed", "5 mins ago"],
  ["TXN003", "Mike Johnson", "Sports Shop", "₹25.00", "Pending", "10 mins ago"],
  ["TXN004", "Sarah Williams", "Campus Cafe", "₹15.75", "Completed", "15 mins ago"],
];

const fallbackStudents = [
  {
    _id: "STU12345",
    name: "John Doe",
    email: "john.doe@university.edu",
    phone: "+1 234 567 8900",
    walletBalance: 245.8,
  },
  {
    _id: "STU12346",
    name: "Jane Smith",
    email: "jane.smith@university.edu",
    phone: "+1 234 567 8901",
    walletBalance: 180.5,
  },
  {
    _id: "STU12347",
    name: "Mike Johnson",
    email: "mike.johnson@university.edu",
    phone: "+1 234 567 8902",
    walletBalance: 92,
  },
  {
    _id: "STU12348",
    name: "Sarah Williams",
    email: "sarah.williams@university.edu",
    phone: "+1 234 567 8903",
    walletBalance: 320.75,
  },
];

const getStoredAdmin = () => {
  try {
    return JSON.parse(sessionStorage.getItem("cpacUser") || "{}");
  } catch {
    return {};
  }
};

const getComparableIdentity = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    return value._id || value.id || value.email || value.name || "";
  }
  return String(value);
};

const isSameUser = (left, right) => {
  const leftIdentity = getComparableIdentity(left).toLowerCase();
  const rightIdentity = getComparableIdentity(right).toLowerCase();

  if (leftIdentity && rightIdentity && leftIdentity === rightIdentity) {
    return true;
  }

  const leftEmail = String(left?.email || "").toLowerCase();
  const rightEmail = String(right?.email || "").toLowerCase();
  if (leftEmail && rightEmail && leftEmail === rightEmail) {
    return true;
  }

  const leftName = String(left?.name || "").toLowerCase();
  const rightName = String(right?.name || "").toLowerCase();
  return Boolean(leftName && rightName && leftName === rightName);
};

const getStudentTransactionRecords = (transactions, student) => {
  if (!student) return [];

  return transactions.filter((transaction) => {
    if (transaction.type === "payment") {
      return isSameUser(transaction.accountHolder || transaction.student || transaction.fromWallet?.owner, student);
    }

    if (transaction.type === "wallet_topup" || transaction.type === "refund") {
      return isSameUser(transaction.accountHolder || transaction.student || transaction.toWallet?.owner, student);
    }

    return isSameUser(transaction.student || transaction.fromWallet?.owner || transaction.toWallet?.owner, student);
  });
};

const getTransactionPartyName = (party) => party?.name || "-";

const buildProfileForm = (user = {}) => ({
  name: user.name || "Admin User",
  email: user.email || "admin@campuswallet.com",
  phone: user.phone || "",
  photo: user.profilePicture || "",
  accountStatus: user.accountStatus || "Active",
  joinDate:
    user.joinDate ||
    (user.createdAt
      ? new Date(user.createdAt).toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric",
        })
      : new Date().toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric",
        })),
});

const getNameInitials = (name = "Admin User") => {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) {
    return "AU";
  }

  const firstInitial = parts[0].charAt(0);
  const lastInitial = parts.length > 1 ? parts[parts.length - 1].charAt(0) : parts[0].charAt(1);

  return `${firstInitial}${lastInitial || ""}`.toUpperCase();
};

function AdminDashboardPage({ setPage }) {
  const [activeView, setActiveView] = useState(() => availableView(window.history.state?.adminView));
  const inExplore = exploreViews.some(([key]) => key === activeView);
  const [exploreOpen, setExploreOpen] = useState(inExplore);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [stats, setStats] = useState(null);
  const [students, setStudents] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [isCreatingVendor, setIsCreatingVendor] = useState(false);
  const [isCreatingCustomer, setIsCreatingCustomer] = useState(false);
  const [transactions, setTransactions] = useState([]);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState({ text: "", view: "" });
  const [error, setError] = useState({ text: "", view: "" });
  const [isLoading, setIsLoading] = useState(true);
  const [walletRequests, setWalletRequests] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const inboxRef = useRef(null);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [transactionTab, setTransactionTab] = useState("student");
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [dashboardModal, setDashboardModal] = useState(() => window.history.state?.dashboardModal || null);
  const [selectedDashboardItem, setSelectedDashboardItem] = useState(() => window.history.state?.selectedDashboardItem || null);

  const notifRef = useRef(null);
  const profileRef = useRef(null);
  const activeViewRef = useRef(activeView);

  const [admin, setAdmin] = useState(getStoredAdmin);

  const [profileForm, setProfileForm] = useState(() => buildProfileForm(getStoredAdmin()));

  const pushDashboardHistory = (state) => {
    window.history.pushState(
      { ...(window.history.state || {}), ...state },
      "",
      window.location.href
    );
  };

  const closeDashboardModal = useCallback(() => {
    if (window.history.state?.dashboardModal) {
      window.history.go(window.history.state.selectedDashboardItem ? -2 : -1);
      return;
    }
    setDashboardModal(null);
    setSelectedDashboardItem(null);
  }, []);

  const selectDashboardItem = (item) => {
    pushDashboardHistory({ selectedDashboardItem: item });
    setSelectedDashboardItem(item);
  };

  useEffect(() => {
    const restoreDashboardHistory = (event) => {
      const state = event.state || {};
      setActiveView(availableView(state.adminView));
      setExploreOpen(exploreViews.some(([key]) => key === state.adminView));
      setDashboardModal(state.dashboardModal || null);
      setSelectedDashboardItem(state.selectedDashboardItem || null);
    };
    window.addEventListener("popstate", restoreDashboardHistory);
    return () => window.removeEventListener("popstate", restoreDashboardHistory);
  }, []);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const clearAlerts = useCallback(() => {
    setMessage({ text: "", view: "" });
    setError({ text: "", view: "" });
  }, []);

  const showMessage = useCallback((text) => {
    setMessage({ text, view: activeViewRef.current });
    setError({ text: "", view: "" });
  }, []);

  const showError = useCallback((text) => {
    setError({ text, view: activeViewRef.current });
    setMessage({ text: "", view: "" });
  }, []);

  useEffect(() => {
    if (!message.text) return undefined;

    const timer = window.setTimeout(() => {
      setMessage((current) => (current === message ? { text: "", view: "" } : current));
    }, 3000);

    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!error.text) return undefined;

    const timer = window.setTimeout(() => {
      setError((current) => (current === error ? { text: "", view: "" } : current));
    }, 3000);

    return () => window.clearTimeout(timer);
  }, [error]);

  const loadAdminData = useCallback(async (query = "", showLoading = true) => {
    if (showLoading) {
      setIsLoading(true);
      setError({ text: "", view: "" });
    }

    try {
      const [statsData, studentsData, vendorsData, transactionsData, walletRequestsData, customersData] = await Promise.all([
        getAdminStats(),
        getAdminStudents(query),
        getAdminVendors(query),
        getAdminTransactions(),
        getAdminWalletRequests(),
        getAdminCustomers(query),
      ]);

      setStats(statsData.stats);
      setStudents(studentsData.students || []);
      setCustomers(customersData.customers || []);
      setVendors(vendorsData.vendors || []);
      setTransactions(transactionsData.transactions || []);

      const formattedRequests = (walletRequestsData.requests || []).map((req) => {
        const date = new Date(req.createdAt);
        const holder = req.accountHolder || req.student || req.customer;
        const prefix = holder?.accountType === "customer" ? "CUS" : "STU";
        return {
          id: req._id || req.id,
          student: holder?.name || "Account holder",
          studentId: holder?._id ? `${prefix}${holder._id.slice(-5).toUpperCase()}` : "-",
          amount: req.amount,
          requestDate: date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
          requestTime: date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
          status: req.status === "completed" ? "approved" : req.status === "failed" ? "rejected" : "pending",
        };
      });
      setWalletRequests(formattedRequests);
    } catch (loadError) {
      if (showLoading) showError(loadError.message);
    } finally {
      if (showLoading) setIsLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    loadAdminData("");

    const interval = window.setInterval(() => {
      loadAdminData(search, false);
    }, 6000);

    return () => window.clearInterval(interval);
  }, [loadAdminData, search]);

  useEffect(() => {
    const refreshOnReturn = () => {
      if (document.visibilityState === "visible") loadAdminData(search, false);
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [loadAdminData, search]);

  useEffect(() => {
    const loadProfile = async () => {
      const token = sessionStorage.getItem("cpacToken");

      if (!token) return;

      try {
        const data = await getProfile(token);
        const safeUser = { ...(data.user || {}) };
        delete safeUser.password;

        setAdmin(safeUser);
        setProfileForm(buildProfileForm(safeUser));
        sessionStorage.setItem("cpacUser", JSON.stringify(safeUser));
      } catch (profileError) {
        console.error("Failed to load admin profile:", profileError);
      }
    };

    loadProfile();
  }, []);

  useEffect(() => {
    if (!sessionStorage.getItem("cpacToken")) return undefined;

    const inbox = createNotificationInbox({
      container: notifRef.current,
      load: getNotifications,
      markRead: markNotificationsRead,
      clear: clearNotifications,
      onChange: data => { setNotifications(data.notifications); setUnreadCount(data.unreadCount); },
      onError: error => console.error("Failed to update notifications:", error),
    });
    inboxRef.current = inbox;
    return () => inbox.stop();
  }, []);

  useEffect(() => {
    function handleClickOutside(event) {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setIsNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setIsProfileOpen(false);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape") {
        setIsNotifOpen(false);
        setIsProfileOpen(false);
        closeDashboardModal();
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [closeDashboardModal]);

  useEffect(() => {
    if (!dashboardModal) return undefined;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [dashboardModal]);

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

  const handleSearch = (event) => {
    event.preventDefault();
    loadAdminData(search);
  };

  const handleVendorStatus = async (vendorId, action) => {
    clearAlerts();

    try {
      const request = action === "activate" ? activateVendor : deactivateVendor;
      await request(vendorId);
      showMessage(`Vendor ${action === "activate" ? "activated" : "deactivated"} successfully.`);
      await loadAdminData(search);
    } catch (statusError) {
      showError(statusError.message);
    }
  };

  const handleCreateCustomer = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    clearAlerts();
    try {
      await createAdminCustomer({
        name: form.get("name"), email: form.get("email"), phone: form.get("phone"),
        samagra_id: form.get("samagra_id"), password: form.get("password"),
      });
      setIsCreatingCustomer(false);
      showMessage("Customer created successfully.");
      await loadAdminData(search, false);
    } catch (createError) {
      showError(createError.message);
    }
  };

  const handleDeleteCustomer = async (customer) => {
    if (!window.confirm(`Remove ${customer.name}? Customers with a balance or transaction history cannot be removed.`)) return;
    clearAlerts();
    try {
      await deleteAdminCustomer(customer._id);
      showMessage("Customer removed successfully.");
      await loadAdminData(search, false);
    } catch (deleteError) {
      showError(deleteError.message);
    }
  };

  const handleVerifyAccount = async (account) => {
    clearAlerts();
    try {
      const data = await verifyAccount(account._id);
      showMessage(data.message || "Account verified successfully.");
      await loadAdminData(search, false);
    } catch (verifyError) {
      showError(verifyError.message);
    }
  };

  const handleWalletRequestStatus = async (requestId, nextStatus) => {
    clearAlerts();

    try {
      await updateWalletRequestStatus(requestId, { status: nextStatus });
      showMessage(`Money addition request ${nextStatus} successfully.`);
      await loadAdminData(search);
    } catch (statusError) {
      showError(statusError.message);
    }
  };

  const handleLogout = () => {
    const token = sessionStorage.getItem("cpacToken");
    if (token) void logoutSession(token).catch(() => {});
    sessionStorage.removeItem("cpacToken");
    sessionStorage.removeItem("cpacUserType");
    sessionStorage.removeItem("cpacUser");
    setPage("admin-login");
  };

  const handleClearNotif = async () => {
    try {
      await inboxRef.current?.clear();
    } catch (notificationError) {
      console.error("Failed to clear notifications:", notificationError);
    }
  };

  const handleProfileChange = (event) => {
    const { name, value } = event.target;
    setProfileForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleProfileImage = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setProfileForm((prev) => ({ ...prev, photo: reader.result }));
    };
    reader.readAsDataURL(file);
  };

  const handleProfileSave = async (event) => {
    event.preventDefault();
    clearAlerts();

    const token = sessionStorage.getItem("cpacToken");

    if (!token) {
      showError("Please login again to save profile changes.");
      return;
    }

    try {
      const data = await updateProfile(
        {
          name: profileForm.name.trim(),
          email: profileForm.email.trim(),
          phone: profileForm.phone.trim(),
          profilePicture: profileForm.photo,
        },
        token
      );
      const safeUser = { ...(data.user || {}) };
      delete safeUser.password;

      setAdmin(safeUser);
      setProfileForm(buildProfileForm(safeUser));
      sessionStorage.setItem("cpacUser", JSON.stringify(safeUser));
      setIsEditingProfile(false);
      showMessage("Profile updated successfully.");
    } catch (saveError) {
      showError(saveError.message);
    }
  };

  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const dynamicTransactionBalance = transactions.reduce((acc, txn) => {
    if (txn.status !== "completed") return acc;
    const amt = Number(txn.amount || 0);
    if (txn.type === "wallet_topup" || txn.type === "refund") {
      return acc + amt;
    }
    if (txn.type === "payment") {
      return acc - amt;
    }
    return acc;
  }, 0);

  const studentTotalBalance = students.reduce(
    (total, student) => total + Number(student.walletBalance || 0),
    0
  );
  const actualTotalBalance = stats?.totalWalletBalance ?? (transactions.length ? Math.max(0, dynamicTransactionBalance) : studentTotalBalance);

  const statCards = [
    {
      type: "students",
      label: "Total Students",
      value: formatNumber(stats?.totalStudents ?? students.length),
      trend: "12% vs last month",
      icon: "students",
      tone: "blue",
    },
    {
      type: "customers",
      label: "Total Customers",
      value: formatNumber(stats?.totalCustomers ?? customers.length),
      trend: stats?.customersLastMonth
        ? `${Number(stats.customerMonthlyTrend || 0) >= 0 ? "+" : ""}${formatNumber(stats.customerMonthlyTrend || 0)}% vs last month`
        : `${formatNumber(stats?.customersThisMonth || 0)} new this month`,
      icon: "students",
      tone: "cyan",
    },
    {
      type: "vendors",
      label: "Total Vendors",
      value: formatNumber(stats?.totalVendors ?? vendors.filter((vendor) => vendor.vendorStatus === "approved").length),
      trend: "5% vs last month",
      icon: "store",
      tone: "cyan",
    },
    {
      type: "transactions",
      label: "Total Transactions",
      value: formatNumber(stats?.totalTransactions ?? transactions.length),
      trend: "18% vs last month",
      icon: "swap",
      tone: "plain",
    },
    {
      type: "wallet",
      label: "Total Wallet Balance",
      value: formatMoney(actualTotalBalance),
      trend: "8% vs last month",
      icon: "wallet",
      tone: "plain",
    },
  ];
  const recentRows = transactions.length
    ? transactions.slice(0, 4).map((transaction, index) => {
        const statusText = transaction.status || "Completed";
        return [
          `TXN${String(index + 1).padStart(3, "0")}`,
          transaction.accountHolder?.name || transaction.student?.name || "-",
          transaction.vendor?.name || "Wallet Top-up",
          formatMoney(transaction.amount),
          <span className={`transaction-status ${String(statusText).toLowerCase()}`}>
            {statusText}
          </span>,
          new Date(transaction.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        ];
      })
    : fallbackTransactions;
  const isCustomerView = activeView === "customers";
  const payerLabel = isCustomerView ? "Customer" : "Student";
  const payerPrefix = isCustomerView ? "CUS" : "STU";
  const payerAccounts = isCustomerView ? customers : students;
  const visibleStudents = isCustomerView ? customers : students.length ? students : fallbackStudents;
  const filteredStudents = visibleStudents.filter((student, index) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;

    const studentId = student._id?.startsWith("STU")
      ? student._id
      : isCustomerView ? `CUS${student._id.slice(-5).toUpperCase()}` : `STU${String(index + 12345)}`;

    return [
      student.name,
      student.email,
      student.phone,
      studentId,
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  const payerTotalBalance = payerAccounts.reduce((total, account) => total + Number(account.walletBalance || 0), 0);
  const averageStudentBalance = payerAccounts.length ? payerTotalBalance / payerAccounts.length : 0;
  const studentStats = [
    [`Total ${payerLabel}s`, formatNumber(payerAccounts.length)],
    ["Active Users", formatNumber(payerAccounts.length), "green"],
    ["Total Balance", formatMoney(payerTotalBalance)],
    ["Avg. Balance", `₹${averageStudentBalance.toFixed(2)}`],
  ];
  const visibleVendors = vendors;
  const filteredVendors = visibleVendors.filter((vendor, index) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;

    const vendorId = vendor._id?.startsWith("V")
      ? vendor._id
      : `V${String(index + 1).padStart(3, "0")}`;

    return [
      vendor.name,
      vendor.owner,
      vendor.email,
      vendor.phone,
      vendorId,
    ].some((value) => String(value || "").toLowerCase().includes(query));
  });

  const getVendorSales = (vendor) => {
    if (vendor.totalSales) {
      return Number(vendor.totalSales);
    }

    return transactions.reduce((total, transaction) => {
      const transactionVendorId = transaction.vendor?._id || transaction.vendor;
      const transactionVendorName = transaction.vendor?.name;
      const isVendorMatch = transactionVendorId === vendor._id || transactionVendorName === vendor.name;

      return isVendorMatch ? total + Number(transaction.amount || 0) : total;
    }, 0);
  };

  const getVendorTransactionRecords = (vendor) =>
    transactions.filter((transaction) => {
      const transactionVendorId =
        transaction.vendor?._id ||
        transaction.vendor ||
        transaction.toWallet?.owner?._id ||
        transaction.toWallet?.owner;
      const transactionVendorName =
        transaction.vendor?.name ||
        transaction.toWallet?.owner?.name;
      const isReceivedPayment = String(transaction.type || "").toLowerCase() === "payment";

      return isReceivedPayment && (transactionVendorId === vendor._id || transactionVendorName === vendor.name);
    });

  const getVendorStatusLabel = (status) => {
    if (status === "approved") {
      return "Active";
    }

    if (status === "rejected") {
      return "Inactive";
    }

    return "Pending";
  };

  const pendingWalletRequests = walletRequests.filter((request) => request.status === "pending").length;
  const adminDisplayName = admin.name || "Admin User";
  const adminPhoto = admin.profilePicture || "";
  const adminInitials = getNameInitials(adminDisplayName);

  const filteredTransactions = transactions.filter((transaction) => {
    const holder = transaction.accountHolder || transaction.student || transaction.customer;
    const type = String(transaction.type || "").toLowerCase();
    const isStudentTransaction = type.includes("student") || type.includes("wallet") || type.includes("topup") || (transaction.student && !transaction.vendor);
    const isVendorTransaction = type.includes("vendor") || type.includes("payment") || type.includes("purchase") || transaction.vendor;

    if (transactionTab === "student") {
      return holder?.accountType === "student" || (!holder?.accountType && isStudentTransaction);
    }
    if (transactionTab === "customer") return holder?.accountType === "customer";
    return isVendorTransaction;
  });

  const openDashboardModal = (type) => {
    pushDashboardHistory({ dashboardModal: type, selectedDashboardItem: null });
    setSelectedDashboardItem(null);
    setDashboardModal(type);
  };

  const openCustomerDetails = (customer) => {
    pushDashboardHistory({ dashboardModal: "customers", selectedDashboardItem: customer });
    setDashboardModal("customers");
    setSelectedDashboardItem(customer);
  };

  const navigateToView = (view) => {
    setMobileNavOpen(false);
    if (view === activeView && !dashboardModal) return;
    setExploreOpen(exploreViews.some(([key]) => key === view));
    pushDashboardHistory({
      adminView: view,
      dashboardModal: null,
      selectedDashboardItem: null,
    });
    setDashboardModal(null);
    setSelectedDashboardItem(null);
    setActiveView(view);
  };

  return (
    <div className="admin-dashboard-page">
      {mobileNavOpen && (
        <button
          className="mobile-sidebar-backdrop"
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <aside
        className={`admin-sidebar${mobileNavOpen ? " mobile-open" : ""}`}
        id="admin-dashboard-sidebar"
        aria-label="Admin navigation"
      >
        <button
          className="mobile-sidebar-close"
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setMobileNavOpen(false)}
        >
          <span aria-hidden="true">×</span>
        </button>
        <div className="admin-brand">
          <Logo subtitle="Admin Panel" />
          <button type="button" aria-label="Collapse sidebar">
            <AdminIcon type="chevron" />
          </button>
        </div>

        <nav aria-label="Admin dashboard navigation">
          {[
            ["dashboard", "Dashboard", "grid"],
            ["students", "Students", "students"],
            ["customers", "Customers", "students"],
            ["devices", "Device Management", "user"],
            ["explore", "Explore MA-PA", "grid"],
            ["vendors", "Vendors", "store"],
            ["transactions", "Transactions", "swap"],
            ["wallet", "Wallet", "wallet"],
            ["profile", "Profile", "user"],
          ].map(([view, label, icon]) => view === "explore" ? (
            <div key={view} className="admin-explore-group">
              <button
                type="button"
                className={inExplore && !exploreOpen ? "active" : ""}
                aria-expanded={exploreOpen}
                aria-controls="admin-explore-links"
                onClick={() => setExploreOpen(open => !open)}
              >
                <AdminIcon type={icon} />
                {label}
                <AdminIcon type="chevron" />
              </button>
              <div id="admin-explore-links" hidden={!exploreOpen}>
                {exploreViews.map(([child, title]) => (
                  <button
                    key={child}
                    type="button"
                    disabled={availableView(child) !== child}
                    className={activeView === child ? "active" : ""}
                    aria-current={activeView === child ? "page" : undefined}
                    onClick={() => navigateToView(child)}
                  >
                    {title}{availableView(child) !== child && " (Coming soon)"}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <button
              className={activeView === view ? "active" : ""}
              key={view}
              type="button"
              onClick={() => navigateToView(view)}
            >
              <AdminIcon type={icon} />
              {label}
            </button>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          <button className="admin-logout" type="button" onClick={handleLogout}>
            <AdminIcon type="logout" />
            Logout
          </button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-navbar">
          <div>
            <h1>
              {["students", "customers"].includes(activeView)
                ? `${payerLabel} Management`
                : activeView === "vendors"
                  ? "Vendor Management"
                  : activeView === "wallet"
                    ? "Wallet Management"
                    : activeView === "explore"
                      ? "Explore MA-PA"
                    : activeView === "order"
                      ? "Order Catalogue"
                    : activeView === "devices"
                      ? "Device Management"
                    : activeView === "dashboard"
                      ? "Dashboard"
                      : activeView === "profile" && isEditingProfile
                        ? "Edit Profile"
                      : pageTitle(activeView)}
            </h1>
            <p>{["students", "customers"].includes(activeView) ? `Manage ${payerLabel.toLowerCase()}s and wallet balances` : today}</p>
          </div>

          <button
            className="mobile-nav-toggle"
            type="button"
            aria-label={mobileNavOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileNavOpen}
            aria-controls="admin-dashboard-sidebar"
            onClick={() => setMobileNavOpen((open) => !open)}
          >
            <span aria-hidden="true">☰</span>
            <span>Menu</span>
          </button>

          <div className="admin-navbar-actions">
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
                <AdminIcon type="bell" />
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
                role="button"
                tabIndex={0}
                onClick={() => {
                  setIsProfileOpen(!isProfileOpen);
                  setIsNotifOpen(false);
                }}
              >
                <div className="profile-summary">
                  <strong>{adminDisplayName}</strong>
                  <span>Administrator</span>
                </div>
                <span className="profile-avatar">
                  {adminPhoto ? (
                    <img src={adminPhoto} alt={`${adminDisplayName} profile`} />
                  ) : (
                    adminInitials
                  )}
                </span>
              </div>

              {isProfileOpen && (
                <div className="profile-dropdown">
                  <div className="profile-dropdown-info">
                    <span className="profile-dropdown-avatar">
                      {adminPhoto ? (
                        <img src={adminPhoto} alt={`${adminDisplayName} profile`} />
                      ) : (
                        adminInitials
                      )}
                    </span>
                    <strong>{adminDisplayName}</strong>
                    <span className="email">{admin.email || "admin@campuswallet.com"}</span>
                    <span className="badge">Administrator</span>
                  </div>
                  <div className="profile-dropdown-actions">
                    <button className="logout-btn" type="button" onClick={handleLogout}>
                      Logout
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {error.text && error.view === activeView && <p className="admin-alert error">{error.text}</p>}
        {message.text && message.view === activeView && <p className="admin-alert success">{message.text}</p>}

        {isCreatingCustomer && (
          <div className="dashboard-modal-backdrop" role="presentation" onMouseDown={() => setIsCreatingCustomer(false)}>
            <section className="dashboard-details-modal customer-create-modal" role="dialog" aria-modal="true" aria-labelledby="customer-create-title" onMouseDown={(event) => event.stopPropagation()}>
              <header className="dashboard-modal-header">
                <div><h2 id="customer-create-title">Add Customer</h2><p>Create a customer wallet account</p></div>
                <button className="dashboard-modal-close" type="button" aria-label="Close" onClick={() => setIsCreatingCustomer(false)}>×</button>
              </header>
              <form className="customer-create-form" onSubmit={handleCreateCustomer}>
                <label>Name<input name="name" required autoComplete="name" /></label>
                <label>Email<input name="email" type="email" required autoComplete="email" /></label>
                <label>Phone<input name="phone" type="tel" autoComplete="tel" /></label>
                <label>Samagra ID<input name="samagra_id" inputMode="numeric" pattern="[0-9]{8}" minLength={8} maxLength={8} required /></label>
                <label>Password<input name="password" type="password" minLength={8} maxLength={16} required autoComplete="new-password" /></label>
                <button className="student-add-button" type="submit">Create Customer</button>
              </form>
            </section>
          </div>
        )}

        {isLoading ? (
          <div className="admin-loading">Loading admin data...</div>
        ) : (
          <>
            {activeView === "devices" && <DeviceManagementSection Icon={AdminIcon} />}
            {activeView === "explore" && <ExploreManagement />}
            {orderApiEnabled && activeView === "order" && <OrderManagement />}
            {orderApiEnabled && activeView === "orders" && <OrderProcessing />}
            {activeView === "dashboard" && (
              <>
                <section className="admin-welcome-banner" aria-label="Welcome to MA-PA Wallet administration">
                  <div className="admin-welcome-copy">
                    <p>Welcome back, Admin</p>
                    <h2>Manage Your MA-PA Wallet</h2>
                    <span>Track students, customers, vendors, transactions and wallet activities in one place.</span>
                  </div>
                  <div className="admin-welcome-art" aria-hidden="true">
                    <span className="admin-art-orbit admin-art-orbit-one" />
                    <span className="admin-art-orbit admin-art-orbit-two" />
                    <span className="admin-chart-plate"><i /><i /><i /></span>
                    <span className="admin-art-wallet"><i /><b /></span>
                    <span className="admin-rupee-coin admin-coin-one">₹</span>
                    <span className="admin-rupee-coin admin-coin-two">₹</span>
                    <span className="admin-rupee-coin admin-coin-three">₹</span>
                  </div>
                  <div className="admin-welcome-date">
                    <span className="admin-calendar-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M8 14h3v3H8z" /></svg>
                    </span>
                    <div><small>Today</small><strong>{today}</strong><span>Have a great day!</span></div>
                  </div>
                </section>
                <section className="admin-stats-grid" aria-label="Dashboard statistics">
                  {statCards.map((card) => (
                    <article
                      className="admin-stat-card clickable"
                      key={card.label}
                      role="button"
                      tabIndex={0}
                      aria-haspopup="dialog"
                      onClick={() => openDashboardModal(card.type)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          openDashboardModal(card.type);
                        }
                      }}
                    >
                      <div>
                        <span>{card.label}</span>
                        <strong>{card.value}</strong>
                        <em>↑ {card.trend}</em>
                      </div>
                      <span className={`admin-stat-icon ${card.tone}`}>
                        <AdminIcon type={card.icon} />
                      </span>
                    </article>
                  ))}
                </section>

                <section className="admin-recent-section">
                  <div className="admin-section-title">
                    <h2>Recent Transactions</h2>
                    <button type="button" onClick={() => navigateToView("transactions")}>View All</button>
                  </div>
                  <AdminTable
                    columns={["Transaction ID", "Account Holder", "Vendor", "Amount", "Status", "Time"]}
                    rows={recentRows}
                    emptyText="No transactions found."
                  />
                </section>
              </>
            )}
            {["students", "customers"].includes(activeView) && (
              <>
                <section className="student-management-stats" aria-label={`${payerLabel} statistics`}>
                  {studentStats.map(([label, value, tone]) => (
                    <article key={label}>
                      <span>{label}</span>
                      <strong className={tone || ""}>{value}</strong>
                    </article>
                  ))}
                </section>

                <section className="student-management-tools" aria-label={`${payerLabel} tools`}>
                  <form className="student-management-search" onSubmit={handleSearch}>
                    <AdminIcon type="search" />
                    <input
                      type="search"
                      placeholder={`Search ${payerLabel.toLowerCase()}s by name, email, phone, or ID...`}
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </form>
                  <button
                    className="student-add-button"
                    type="button"
                    onClick={() => isCustomerView ? setIsCreatingCustomer(true) : showMessage("Students can be added from their separate signup flow.")}
                  >
                    <span>+</span>
                    Add {payerLabel}
                  </button>
                </section>

                <section className="student-management-table">
                  <div className="admin-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{payerLabel} ID</th>
                          <th>Name</th>
                          <th>Phone</th>
                          <th>{isCustomerView ? "Samagra ID" : "Student ID"}</th>
                          <th>Registered On</th>
                          <th>Wallet Balance</th>
                          <th>Status</th>
                          <th>Verification</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStudents.map((student, index) => {
                          const studentId = student._id?.startsWith("STU")
                            ? student._id
                            : isCustomerView ? `${payerPrefix}${student._id.slice(-5).toUpperCase()}` : `STU${String(index + 12345)}`;
                          const isVerified = student.accountVerificationStatus === "verified";

                          return (
                            <tr key={student._id || student.email}>
                              <td>{studentId}</td>
                              <td>
                                <div className="student-name-cell">
                                  <span>
                                    <AdminIcon type="user" />
                                  </span>
                                  <div>
                                    <strong>{student.name}</strong>
                                    <em>{student.email}</em>
                                  </div>
                                </div>
                              </td>
                              <td>{student.phone || "-"}</td>
                              <td>{(isCustomerView ? student.samagra_id : student.student_id) || "-"}</td>
                              <td>{student.createdAt ? new Date(student.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "-"}</td>
                              <td className="student-balance">{`₹${Number(student.walletBalance || 0).toFixed(2)}`}</td>
                              <td><span className="student-active-pill">Active</span></td>
                              <td>
                                <span className={`student-verification-pill ${isVerified ? "verified" : "unverified"}`}>
                                  {isVerified ? "Verified" : "Unverified"}
                                </span>
                              </td>
                              <td>
                                <button className="student-money-button" type="button" onClick={() => isCustomerView ? openCustomerDetails(student) : navigateToView("wallet")}>
                                  <span>₹</span>
                                  {isCustomerView ? "Details" : "Add Money"}
                                </button>
                                {!isVerified && student._id && (
                                  <button className="student-verify-button" type="button" onClick={() => handleVerifyAccount(student)}>Verify Account</button>
                                )}
                                {isCustomerView && <button className="customer-remove-button" type="button" onClick={() => handleDeleteCustomer(student)}>Remove</button>}
                              </td>
                            </tr>
                          );
                        })}
                        {!filteredStudents.length && <tr><td colSpan={9}>No {payerLabel.toLowerCase()}s found.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}

            {activeView === "vendors" && (
              <>
                <section className="vendor-management-tools" aria-label="Vendor tools">
                  <form className="vendor-management-search" onSubmit={handleSearch}>
                    <AdminIcon type="search" />
                    <input
                      type="search"
                      placeholder="Search vendors by name, email, phone, or ID..."
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </form>
                  <button
                    className="vendor-add-button"
                    type="button"
                    onClick={() => setIsCreatingVendor(true)}
                  >
                    <span>+</span>
                    Add Vendor
                  </button>
                </section>

                <section className="vendor-management-table">
                  <div className="admin-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Vendor ID</th>
                          <th>Shop Name</th>
                          <th>Owner</th>
                          <th>Email</th>
                          <th>Phone</th>
                          <th>Status</th>
                          <th>Total Sales</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredVendors.map((vendor, index) => {
                          const statusLabel = getVendorStatusLabel(vendor.vendorStatus);
                          const vendorId = vendor._id?.startsWith("V")
                            ? vendor._id
                            : `V${String(index + 1).padStart(3, "0")}`;

                          return (
                            <tr key={vendor._id || vendor.email}>
                              <td>{vendorId}</td>
                              <td>{vendor.name}</td>
                              <td>{vendor.owner || vendor.name}</td>
                              <td>{vendor.email}</td>
                              <td>{vendor.phone || "-"}</td>
                              <td>
                                <span className={`vendor-status ${statusLabel.toLowerCase()}`}>
                                  {statusLabel}
                                </span>
                              </td>
                              <td className="vendor-sales">{formatMoney(getVendorSales(vendor))}</td>
                              <td>
                                <div className="vendor-row-actions">
                                  <button
                                    type="button"
                                    aria-label={`View ${vendor.name}`}
                                    title="View vendor details"
                                    onClick={() => {
                                      openDashboardModal("vendors");
                                      selectDashboardItem(vendor);
                                    }}
                                  >
                                    <AdminIcon type="qr" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Activate ${vendor.name}`}
                                    title="Activate vendor"
                                    onClick={() => handleVendorStatus(vendor._id, "activate")}
                                    disabled={vendor.vendorStatus === "approved"}
                                  >
                                    <AdminIcon type="edit" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Deactivate ${vendor.name}`}
                                    title="Deactivate vendor"
                                    onClick={() => handleVendorStatus(vendor._id, "deactivate")}
                                    disabled={vendor.vendorStatus === "rejected"}
                                  >
                                    <AdminIcon type="trash" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {!filteredVendors.length && <tr><td colSpan={8}>No vendors found. Create a vendor to send onboarding credentials.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
            {activeView === "transactions" && (
              <section className="admin-panel">
                <div className="admin-panel-heading">
                  <h2>Transaction History</h2>
                  <span>{filteredTransactions.length} recent</span>
                </div>
                <div className="transaction-tabs">
                  <button
                    type="button"
                    className={transactionTab === "student" ? "active" : ""}
                    onClick={() => setTransactionTab("student")}
                  >
                    Student Transactions
                  </button>
                  <button type="button" className={transactionTab === "customer" ? "active" : ""} onClick={() => setTransactionTab("customer")}>
                    Customer Transactions
                  </button>
                  <button
                    type="button"
                    className={transactionTab === "vendor" ? "active" : ""}
                    onClick={() => setTransactionTab("vendor")}
                  >
                    Vendor Transactions
                  </button>
                </div>
                <AdminTable
                  columns={["Account Holder", "Vendor", "Type", "Amount", "Status", "Date"]}
                  rows={filteredTransactions.map((transaction) => {
                    const statusText = transaction.status || "Completed";
                    return [
                      transaction.accountHolder?.name || transaction.student?.name || "-",
                      transaction.vendor?.name || "-",
                      transaction.type?.replace("_", " ") || "payment",
                      formatMoney(transaction.amount),
                      <span className={`transaction-status ${String(statusText).toLowerCase()}`}>
                        {statusText}
                      </span>,
                      new Date(transaction.createdAt).toLocaleString(),
                    ];
                  })}
                  emptyText="No transactions found."
                />
              </section>
            )}

            {activeView === "profile" && (
              <section className="admin-profile-page">
                <div className={`admin-profile-grid ${isEditingProfile ? "is-editing" : ""}`}>
                  {!isEditingProfile ? (
                    <section className="admin-panel admin-profile-card">
                      <div className="admin-profile-top">
                        <div className="admin-profile-photo">
                          {profileForm.photo ? (
                            <img src={profileForm.photo} alt="Profile" />
                          ) : (
                            <span>{getNameInitials(profileForm.name)}</span>
                          )}
                        </div>
                        <div>
                          <h2>{profileForm.name}</h2>
                          <span>Administrator</span>
                        </div>
                      </div>
                      <div className="admin-profile-details">
                        <div>
                          <strong>Full Name</strong>
                          <span>{profileForm.name}</span>
                        </div>
                        <div>
                          <strong>Role</strong>
                          <span>Administrator</span>
                        </div>
                        <div>
                          <strong>Email</strong>
                          <span>{profileForm.email}</span>
                        </div>
                        <div>
                          <strong>Phone Number</strong>
                          <span>{profileForm.phone || "Not available"}</span>
                        </div>
                        <div>
                          <strong>Account Status</strong>
                          <span className="admin-profile-status">{profileForm.accountStatus}</span>
                        </div>
                        <div>
                          <strong>Join Date</strong>
                          <span>{profileForm.joinDate}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="admin-profile-edit-button"
                        onClick={() => setIsEditingProfile(true)}
                      >
                        Edit Profile
                      </button>
                    </section>
                  ) : (
                    <section className="admin-panel admin-profile-edit-card">
                      <div className="admin-panel-heading">
                        <h2>Edit Profile</h2>
                        <span>Update your account details</span>
                      </div>
                      <form onSubmit={handleProfileSave} className="admin-profile-form">
                        <label className="admin-profile-edit-photo" aria-label="Profile photo">
                          <span className="admin-profile-photo">
                            {profileForm.photo ? (
                              <img src={profileForm.photo} alt="Profile" />
                            ) : (
                              <span>{getNameInitials(profileForm.name)}</span>
                            )}
                          </span>
                          <input type="file" accept="image/*" onChange={handleProfileImage} />
                        </label>
                        <label>
                          Full Name
                          <input
                            type="text"
                            name="name"
                            value={profileForm.name}
                            onChange={handleProfileChange}
                          />
                        </label>
                        <label>
                          Email
                          <input
                            type="email"
                            name="email"
                            value={profileForm.email}
                            onChange={handleProfileChange}
                          />
                        </label>
                        <label>
                          Phone Number
                          <input
                            type="tel"
                            name="phone"
                            value={profileForm.phone}
                            onChange={handleProfileChange}
                          />
                        </label>
                        <div className="admin-profile-form-actions">
                          <button type="submit">Save Changes</button>
                          <button type="button" onClick={() => setIsEditingProfile(false)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    </section>
                  )}
                </div>
              </section>
            )}

            {activeView === "wallet" && (
              <>
                <section className="wallet-management-stats" aria-label="Wallet request statistics">
                  {[
                    ["Pending Requests", pendingWalletRequests, "orange"],
                    ["Approved Today", 12, "green"],
                    ["Total Added Today", "₹1,850", ""],
                    ["Avg. Request", "₹75.00", ""],
                  ].map(([label, value, tone]) => (
                    <article key={label}>
                      <span>{label}</span>
                      <strong className={tone}>{value}</strong>
                    </article>
                  ))}
                </section>

                <section className="wallet-management-section">
                  <h2>Add Money Requests</h2>
                  <div className="admin-table-wrap wallet-management-table">
                    <table>
                      <thead>
                        <tr>
                          <th>Request ID</th>
                          <th>Account Holder</th>
                          <th>Amount</th>
                          <th>Request Date</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {walletRequests.map((request) => (
                          <tr key={request.id}>
                            <td>{request.id}</td>
                            <td>
                              <div className="wallet-student-cell">
                                <strong>{request.student}</strong>
                                <span>{request.studentId}</span>
                              </div>
                            </td>
                            <td className="wallet-request-amount">{`₹${Number(request.amount).toFixed(2)}`}</td>
                            <td>
                              <div className="wallet-date-cell">
                                <strong>{request.requestDate}</strong>
                                <span>{request.requestTime}</span>
                              </div>
                            </td>
                            <td>
                              <span className={`wallet-request-status ${request.status}`}>
                                <AdminIcon
                                  type={
                                    request.status === "pending"
                                      ? "clock"
                                      : request.status === "approved"
                                        ? "check"
                                        : "x"
                                  }
                                />
                                {request.status}
                              </span>
                            </td>
                            <td>
                              {request.status === "pending" ? (
                                <div className="wallet-request-actions">
                                  <button
                                    className="approve"
                                    type="button"
                                    onClick={() => handleWalletRequestStatus(request.id, "approved")}
                                  >
                                    <AdminIcon type="check" />
                                    Approve
                                  </button>
                                  <button
                                    className="reject"
                                    type="button"
                                    onClick={() => handleWalletRequestStatus(request.id, "rejected")}
                                  >
                                    <AdminIcon type="x" />
                                    Reject
                                  </button>
                                </div>
                              ) : (
                                <span className="wallet-no-action">-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </>
        )}

        {dashboardModal && (
          <DashboardDetailsModal
            type={dashboardModal}
            students={dashboardModal === "wallet" ? [...students, ...customers] : dashboardModal === "customers" ? customers : students}
            vendors={vendors}
            transactions={transactions}
            selectedItem={selectedDashboardItem}
            onSelect={selectDashboardItem}
            onBack={() => window.history.back()}
            onClose={closeDashboardModal}
            getVendorSales={getVendorSales}
            getVendorTransactionRecords={getVendorTransactionRecords}
          />
        )}
      </main>
      {isCreatingVendor && <VendorCreateDialog
        onClose={() => setIsCreatingVendor(false)}
        onCreated={(text) => {
          setIsCreatingVendor(false);
          showMessage(text);
          loadAdminData(search);
        }}
      />}
    </div>
  );
}

function DashboardDetailsModal({
  type,
  students,
  vendors,
  transactions,
  selectedItem,
  onSelect,
  onBack,
  onClose,
  getVendorSales,
  getVendorTransactionRecords,
}) {
  const [studentTransactionTarget, setStudentTransactionTarget] = useState(null);
  const [vendorTransactionTarget, setVendorTransactionTarget] = useState(null);
  const [peopleSearchTerm, setPeopleSearchTerm] = useState("");

  const title = {
    students: "All Students",
    customers: "All Customers",
    vendors: "All Vendors",
    transactions: "All Transactions",
    wallet: "Student & Customer Wallet Balances",
  }[type];

  const studentTransactions = type === "vendors" ? [] : getStudentTransactionRecords(transactions, selectedItem);
  const vendorTransactions =
    type === "vendors" && selectedItem ? getVendorTransactionRecords(selectedItem) : [];
  const isStudentTransactionView = Boolean(studentTransactionTarget);
  const isVendorTransactionView = Boolean(vendorTransactionTarget);
  const detailTitle = type === "vendors" ? "Vendor Details" : selectedItem?.accountType === "customer" ? "Customer Details" : "Student Details";
  const isPeopleList = type === "students" || type === "customers" || type === "vendors" || type === "wallet";
  const people = type === "vendors" ? vendors : students;
  const canSearchPeople = type === "students" || type === "customers" || type === "vendors";
  const visiblePeople =
    canSearchPeople && peopleSearchTerm.trim()
      ? people.filter((person) =>
          String(person.name || "").toLowerCase().includes(peopleSearchTerm.trim().toLowerCase())
        )
      : people;

  useEffect(() => {
    setStudentTransactionTarget(null);
    setVendorTransactionTarget(null);
    setPeopleSearchTerm("");
  }, [selectedItem, type]);

  return (
    <div className="dashboard-modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="dashboard-details-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dashboard-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dashboard-modal-header">
          <div>
            {selectedItem && (
              <button
                className="dashboard-modal-back"
                type="button"
                onClick={isVendorTransactionView ? () => setVendorTransactionTarget(null) : onBack}
              >
                ← Back
              </button>
            )}
            <div className="dashboard-modal-title-row">
              <h2 id="dashboard-modal-title">
                {isVendorTransactionView ? "Received Transactions" : selectedItem ? detailTitle : title}
              </h2>
              {!selectedItem && canSearchPeople && (
                <input
                  className="dashboard-student-search"
                  type="search"
                  value={peopleSearchTerm}
                  onChange={(event) => setPeopleSearchTerm(event.target.value)}
                  placeholder="Search by name"
                  aria-label={`Search ${type} by name`}
                />
              )}
            </div>
            {!selectedItem && (
              <p>
                {type === "transactions"
                  ? `${transactions.length} transaction${transactions.length === 1 ? "" : "s"}`
                  : `${people.length} ${type === "vendors" ? "vendor" : type === "wallet" ? "account holder" : type === "customers" ? "customer" : "student"}${people.length === 1 ? "" : "s"}`}
              </p>
            )}
          </div>
          <button className="dashboard-modal-close" type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="dashboard-modal-body">
          {isStudentTransactionView ? (
            studentTransactionTarget?.accountType === "customer" ? (
              <CustomerTransactionPanel customer={studentTransactionTarget} transactions={studentTransactions} />
            ) : (
              <StudentTransactionPanel student={studentTransactionTarget} transactions={studentTransactions} />
            )
          ) : isVendorTransactionView ? (
            <VendorReceivedTransactionsPage vendor={vendorTransactionTarget} transactions={vendorTransactions} />
          ) : selectedItem ? (
            <PersonDetails
              person={selectedItem}
              isVendor={type === "vendors"}
              totalSales={type === "vendors" ? getVendorSales(selectedItem) : null}
              totalTransactions={type === "vendors" ? vendorTransactions.length : studentTransactions.length}
              onShowTransactions={() =>
                type === "vendors"
                  ? setVendorTransactionTarget(selectedItem)
                  : setStudentTransactionTarget(selectedItem)
              }
            />
          ) : type === "transactions" ? (
            <TransactionDetailsList transactions={transactions} />
          ) : isPeopleList ? (
            visiblePeople.length ? (
              <div className="dashboard-people-list">
                {visiblePeople.map((person) => (
                  <button
                    type="button"
                    className="dashboard-person-row"
                    key={person._id || person.email}
                    onClick={() => onSelect(person)}
                  >
                    <span className="dashboard-person-avatar">
                      {String(person.name || "?").charAt(0).toUpperCase()}
                    </span>
                    <span className="dashboard-person-info">
                      <strong>{person.name || "Unnamed user"}</strong>
                      <small>{person.email || "No email available"}</small>
                    </span>
                    <span className="dashboard-person-amount">
                      {type === "vendors" ? "Total received" : "Wallet balance"}
                      <strong>
                        {formatMoney(type === "vendors" ? getVendorSales(person) : person.walletBalance)}
                      </strong>
                    </span>
                    <span className="dashboard-row-chevron">›</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="dashboard-modal-empty">
                {canSearchPeople && peopleSearchTerm.trim()
                  ? `No ${type === "vendors" ? "vendors" : "students"} found with this name.`
                  : "No records found."}
              </p>
            )
          ) : null}
        </div>
      </section>
    </div>
  );
}

function PersonDetails({ person, isVendor, totalSales, totalTransactions, onShowTransactions }) {
  const fields = [
    { label: "Name", value: person.name || "-" },
    { label: "Email", value: person.email || "-" },
    { label: "Phone", value: person.phone || "-" },
    { label: "Account type", value: isVendor ? "Vendor" : person.accountType === "customer" ? "Customer" : "Student" },
    { label: "Account status", value: isVendor ? (person.vendorStatus === "approved" ? "Active" : person.vendorStatus === "rejected" ? "Inactive" : "Pending") : pageTitle(person.accountStatus || "active") },
    ...(!isVendor && person.accountType !== "admin" ? [{ label: "Verification status", value: person.accountVerificationStatus === "verified" ? "Verified" : "Unverified" }] : []),
    { label: "Wallet balance", value: formatMoney(person.walletBalance) },
    ...(isVendor ? [{ label: "Total amount received", value: formatMoney(totalSales) }] : []),
    { label: "Transactions", value: formatNumber(totalTransactions), actionLabel: "Show More", onAction: onShowTransactions },
    { label: "Joined", value: person.createdAt ? new Date(person.createdAt).toLocaleString() : "-" },
  ];

  return (
    <div className="dashboard-person-details">
      <div className="dashboard-detail-identity">
        <span>{String(person.name || "?").charAt(0).toUpperCase()}</span>
        <div>
          <h3>{person.name || "Unnamed user"}</h3>
          <p>{person.email || "No email available"}</p>
        </div>
      </div>
      <dl>
        {fields.map((field) => (
          <div key={field.label} style={field.actionLabel ? { alignItems: "center" } : undefined}>
            <dt>{field.label}</dt>
            <dd
              className={field.label === "Account status" && field.value === "Active" ? "active-status" : ""}
              style={field.actionLabel ? { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "12px" } : undefined}
            >
              <span>{field.value}</span>
              {field.actionLabel && (
                <button
                  type="button"
                  onClick={field.onAction}
                  style={{
                    border: 0,
                    borderRadius: "8px",
                    padding: "7px 12px",
                    background: "#2563eb",
                    color: "#ffffff",
                    font: "inherit",
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {field.actionLabel}
                </button>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function VendorReceivedTransactionsPage({ vendor, transactions }) {
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [currentPage, setCurrentPage] = useState(1);

  const receivedTransactions = [...transactions].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  const totalReceivedAmount = receivedTransactions.reduce(
    (total, transaction) => total + Number(transaction.amount || 0),
    0
  );
  const latestPaymentDate = receivedTransactions[0]?.createdAt
    ? new Date(receivedTransactions[0].createdAt).toLocaleString()
    : "-";

  const filteredTransactions = receivedTransactions.filter((transaction) => {
    const transactionId = String(transaction._id || transaction.id || "");
    const status = String(transaction.status || "completed").toLowerCase();
    const transactionType = String(transaction.type || "").toLowerCase();

    const matchesSearch = !searchTerm.trim() || transactionId.toLowerCase().includes(searchTerm.trim().toLowerCase());
    const matchesStatus = statusFilter === "all" || status === statusFilter;
    const matchesType = typeFilter === "all" || transactionType === typeFilter;
    const transactionDate = transaction.createdAt ? new Date(transaction.createdAt) : null;
    const matchesStartDate = !startDate || (transactionDate && !Number.isNaN(transactionDate.getTime()) && transactionDate >= new Date(`${startDate}T00:00:00`));
    const endExclusive = endDate ? new Date(`${endDate}T00:00:00`) : null;
    if (endExclusive) endExclusive.setDate(endExclusive.getDate() + 1);
    const matchesEndDate = !endDate || (transactionDate && !Number.isNaN(transactionDate.getTime()) && transactionDate < endExclusive);

    return matchesSearch && matchesStatus && matchesType && matchesStartDate && matchesEndDate;
  });

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredTransactions.length / pageSize));
  const visiblePage = Math.min(currentPage, totalPages);
  const pageTransactions = filteredTransactions.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, typeFilter, startDate, endDate]);

  const getReceivedTransactionRow = (transaction) => {
    const createdAt = transaction.createdAt ? new Date(transaction.createdAt) : null;
    const student = transaction.accountHolder || transaction.student || transaction.fromWallet?.owner;

    return {
      id: transaction._id || transaction.id || "-",
      studentName: student?.name || "-",
      studentEmail: student?.email || "-",
      amount: formatMoney(transaction.amount),
      dateTime: createdAt ? createdAt.toLocaleString() : "-",
      paymentStatus: transaction.status || "completed",
    };
  };

  const handleExportReceivedTransactions = () => {
    const headers = [
      "Transaction ID",
      "Payer Name",
      "Payer Email",
      "Amount",
      "Date & Time",
      "Payment Status",
    ];
    const rows = filteredTransactions.map((transaction) => {
      const row = getReceivedTransactionRow(transaction);
      return [
        row.id,
        row.studentName,
        row.studentEmail,
        row.amount,
        row.dateTime,
        row.paymentStatus,
      ];
    });
    const vendorName = sanitizeFileNamePart(vendor?.name);
    const fileName = `Vendor_Received_Transactions_${vendorName}_${getDateStamp()}.xlsx`;
    downloadBlob(createXlsxBlob(headers, rows), fileName);
  };

  if (!receivedTransactions.length) {
    return <p className="dashboard-modal-empty">No received transactions found for this vendor.</p>;
  }

  return (
    <div className="dashboard-student-transactions-panel">
      <section
        className="dashboard-student-transactions-summary"
        aria-label={`${vendor?.name || "Vendor"} received transaction summary`}
      >
        <article className="dashboard-student-transactions-summary-card">
          <span>Total Transactions</span>
          <strong>{formatNumber(receivedTransactions.length)}</strong>
        </article>
        <article className="dashboard-student-transactions-summary-card">
          <span>Total Received Amount</span>
          <strong>{formatMoney(totalReceivedAmount)}</strong>
        </article>
        <article className="dashboard-student-transactions-summary-card">
          <span>Latest Payment</span>
          <strong>{latestPaymentDate}</strong>
        </article>
      </section>

      <section className="dashboard-student-transactions-toolbar" aria-label="Vendor transaction filters">
        <div className="dashboard-student-transactions-field">
          <label htmlFor="vendor-transaction-search">Search by Transaction ID</label>
          <input
            id="vendor-transaction-search"
            type="search"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Search transaction ID"
          />
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="vendor-transaction-status">Filter by Status</label>
          <select id="vendor-transaction-status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">All</option>
            <option value="completed">Completed</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="vendor-transaction-type">Filter by Transaction Type</label>
          <select id="vendor-transaction-type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
            <option value="all">All</option>
            <option value="payment">Received</option>
          </select>
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="vendor-transaction-sort">Sort by Date</label>
          <select id="vendor-transaction-sort" value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
          </select>
        </div>
      </section>

      {sortedTransactions.length === 0 ? (
        <p className="dashboard-modal-empty">No transactions match the selected filters.</p>
      ) : (
        <>
          <div className="dashboard-student-transactions-table">
            <table>
              <thead>
                <tr>
                  <th>Transaction ID</th>
                  <th>Payer Name</th>
                  <th>Payer Email</th>
                  <th>Amount</th>
                  <th>Date &amp; Time</th>
                  <th>Payment Status</th>
                </tr>
              </thead>
              <tbody>
                {pageTransactions.map((transaction) => {
                  const row = getReceivedTransactionRow(transaction);

                  return (
                    <tr key={transaction._id || transaction.id}>
                      <td>{row.id}</td>
                      <td>{row.studentName}</td>
                      <td>{row.studentEmail}</td>
                      <td>{row.amount}</td>
                      <td>{row.dateTime}</td>
                      <td>
                        <span className={`transaction-status ${String(row.paymentStatus).toLowerCase()}`}>
                          {row.paymentStatus}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="dashboard-student-transactions-pagination">
            <span>
              Showing {pageTransactions.length} of {sortedTransactions.length} transactions
            </span>
            <div>
              <button
                type="button"
                onClick={handleExportReceivedTransactions}
                style={{
                  background: "#2563eb",
                  borderColor: "#2563eb",
                  color: "#ffffff",
                }}
              >
                Export
              </button>
              <button type="button" onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} disabled={visiblePage === 1}>
                Previous
              </button>
              <span>
                Page {visiblePage} of {totalPages}
              </span>
              <button type="button" onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} disabled={visiblePage === totalPages}>
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
function CustomerTransactionPanel({ customer, transactions }) {
  return <PersonTransactionPanel person={customer} transactions={transactions} roleLabel="Customer" />;
}

function StudentTransactionPanel({ student, transactions }) {
  return <PersonTransactionPanel person={student} transactions={transactions} roleLabel="Student" />;
}

function PersonTransactionPanel({ person, transactions, roleLabel }) {
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    setIsLoading(true);
    const timer = window.setTimeout(() => setIsLoading(false), 0);
    return () => window.clearTimeout(timer);
  }, [person, transactions]);

  const studentTransactions = [...transactions].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  const chronologicalTransactions = [...studentTransactions].sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
  const balanceFieldNames = {
    initial: ["initialBalance", "balanceBefore", "walletBalanceBefore"],
    total: ["totalBalance", "balanceAfter", "walletBalanceAfter", "runningBalance"],
  };
  const getStoredBalance = (transaction, fieldNames) => {
    const fieldName = fieldNames.find((name) => transaction[name] !== undefined && transaction[name] !== null);
    return fieldName ? Number(transaction[fieldName]) : null;
  };
  const transactionBalances = chronologicalTransactions.reduce(
    (accumulator, transaction) => {
      const transactionId = transaction._id || transaction.id;
      const amount = Number(transaction.amount || 0);
      const isCompleted = transaction.status === "completed" || !transaction.status;
      const isCredit = transaction.type === "wallet_topup" || transaction.type === "refund";
      const storedTotalBalance = getStoredBalance(transaction, balanceFieldNames.total);
      const storedInitialBalance = getStoredBalance(transaction, balanceFieldNames.initial);
      const initialBalance = storedInitialBalance ?? accumulator.runningBalance;
      const totalBalance = storedTotalBalance ?? (
        isCompleted
          ? (isCredit ? initialBalance + amount : Math.max(0, initialBalance - amount))
          : initialBalance
      );

      accumulator.byId[String(transactionId)] = { initialBalance, totalBalance };
      if (isCompleted) {
        accumulator.runningBalance = totalBalance;
      }
      return accumulator;
    },
    { byId: {}, runningBalance: 0 }
  ).byId;

  const summary = studentTransactions.reduce(
    (accumulator, transaction) => {
      const amount = Number(transaction.amount || 0);
      const isCredit = transaction.type === "wallet_topup" || transaction.type === "refund";
      const isDebit = transaction.type === "payment";

      accumulator.totalTransactions += 1;
      if (isCredit) {
        accumulator.totalCreditAmount += amount;
      }
      if (isDebit) {
        accumulator.totalDebitAmount += amount;
        accumulator.totalAmountSpent += amount;
      }
      if (transaction.type === "wallet_topup") {
        accumulator.totalAmountAdded += amount;
      }
      return accumulator;
    },
    {
      totalTransactions: 0,
      totalCreditAmount: 0,
      totalDebitAmount: 0,
      totalAmountSpent: 0,
      totalAmountAdded: 0,
    }
  );

  const filteredTransactions = studentTransactions.filter((transaction) => {
    const transactionId = String(transaction._id || transaction.id || "");
    const status = String(transaction.status || "completed").toLowerCase();
    const transactionType = transaction.type === "payment" ? "debit" : "credit";

    const matchesSearch = !searchTerm.trim() || transactionId.toLowerCase().includes(searchTerm.trim().toLowerCase());
    const matchesStatus = statusFilter === "all" || status === statusFilter;
    const matchesType = typeFilter === "all" || transactionType === typeFilter;
    const transactionDate = transaction.createdAt ? new Date(transaction.createdAt) : null;
    const hasValidTransactionDate = transactionDate && !Number.isNaN(transactionDate.getTime());
    const startBoundary = startDate ? new Date(`${startDate}T00:00:00`) : null;
    const endBoundary = endDate ? new Date(`${endDate}T00:00:00`) : null;
    if (endBoundary) endBoundary.setDate(endBoundary.getDate() + 1);
    const matchesStartDate = !startBoundary || (hasValidTransactionDate && transactionDate >= startBoundary);
    const matchesEndDate = !endBoundary || (hasValidTransactionDate && transactionDate < endBoundary);

    return matchesSearch && matchesStatus && matchesType && matchesStartDate && matchesEndDate;
  });

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredTransactions.length / pageSize));
  const visiblePage = Math.min(currentPage, totalPages);
  const pageTransactions = filteredTransactions.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, statusFilter, typeFilter, startDate, endDate]);

  const getTransactionRow = (transaction) => {
    const createdAt = transaction.createdAt ? new Date(transaction.createdAt) : null;
    const isCredit = transaction.type === "wallet_topup" || transaction.type === "refund";
    const amountPrefix = isCredit ? "+" : "-";
    const transactionType = isCredit ? "Credit" : "Debit";
    const balances = transactionBalances[String(transaction._id || transaction.id)] || {
      initialBalance: 0,
      totalBalance: 0,
    };

    return {
      id: transaction._id || transaction.id || "-",
      date: createdAt ? createdAt.toLocaleDateString() : "-",
      time: createdAt ? createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "-",
      initialBalance: formatMoney(balances.initialBalance),
      amount: `${amountPrefix}${formatMoney(transaction.amount).replace(/^₹/, "₹")}`,
      totalBalance: formatMoney(balances.totalBalance),
      transactionType,
      vendorName: getTransactionPartyName(transaction.vendor || transaction.toWallet?.owner),
      studentName: getTransactionPartyName(transaction.accountHolder || transaction.student || transaction.customer || transaction.fromWallet?.owner || transaction.toWallet?.owner),
      paymentStatus: transaction.status || "completed",
    };
  };

  const getExportData = () => {
    const headers = [
      "Transaction ID",
      "Date",
      "Time",
      "Initial Balance",
      "Amount",
      "Total Balance",
      "Transaction Type",
      "Vendor Name",
      `${roleLabel} Name`,
      "Payment Status",
    ];
    const rows = filteredTransactions.map((transaction) => {
      const row = getTransactionRow(transaction);
      return [
        row.id,
        row.date,
        row.time,
        row.initialBalance,
        row.amount,
        row.totalBalance,
        row.transactionType,
        row.vendorName,
        row.studentName,
        row.paymentStatus,
      ];
    });

    return { headers, rows };
  };

  const getExportFileBaseName = () => {
    const personName = sanitizeFileNamePart(person?.name);
    return `${roleLabel}_Transactions_${personName}_${getDateStamp()}`;
  };

  const handleExportTransactions = () => {
    const { headers, rows } = getExportData();
    const fileBaseName = getExportFileBaseName();
    downloadBlob(createXlsxBlob(headers, rows), `${fileBaseName}.xlsx`);
  };

  if (isLoading) {
    return (
      <div className="dashboard-student-transactions-loading">
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "12px" }}>
          <div className="spinner" style={{ width: "32px", height: "32px", border: "3px solid rgba(36, 68, 194, 0.14)", borderTopColor: "#2444c2", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
          <span>Loading transaction history...</span>
        </div>
      </div>
    );
  }

  if (!studentTransactions.length) {
    return <p className="dashboard-modal-empty">No transactions found for this {roleLabel.toLowerCase()}.</p>;
  }

  return (
    <div className="dashboard-student-transactions-panel">
      <section className="dashboard-student-transactions-summary" aria-label="Transaction summary">
        <article className="dashboard-student-transactions-summary-card">
          <span>Total Transactions</span>
          <strong>{formatNumber(summary.totalTransactions)}</strong>
        </article>
        <article className="dashboard-student-transactions-summary-card">
          <span>Total Credit Amount</span>
          <strong>{formatMoney(summary.totalCreditAmount)}</strong>
        </article>
        <article className="dashboard-student-transactions-summary-card">
          <span>Total Debit Amount</span>
          <strong>{formatMoney(summary.totalDebitAmount)}</strong>
        </article>
      </section>

      <section className="dashboard-student-transactions-toolbar" aria-label="Transaction filters">
        <div className="dashboard-student-transactions-field">
          <label htmlFor="student-transaction-search">Search by Transaction ID</label>
          <input
            id="student-transaction-search"
            type="search"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Search transaction ID"
          />
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="student-transaction-status">Filter by Status</label>
          <select id="student-transaction-status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">All</option>
            <option value="completed">Completed</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="student-transaction-type">Filter by Transaction Type</label>
          <select id="student-transaction-type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
            <option value="all">All</option>
            <option value="credit">Credit</option>
            <option value="debit">Debit</option>
          </select>
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="student-transaction-start-date">From Date</label>
          <input
            id="student-transaction-start-date"
            type="date"
            value={startDate}
            max={endDate || undefined}
            onChange={(event) => setStartDate(event.target.value)}
          />
        </div>

        <div className="dashboard-student-transactions-field">
          <label htmlFor="student-transaction-end-date">To Date</label>
          <input
            id="student-transaction-end-date"
            type="date"
            value={endDate}
            min={startDate || undefined}
            onChange={(event) => setEndDate(event.target.value)}
          />
        </div>

        {(startDate || endDate) && (
          <div className="dashboard-student-transactions-field">
            <span className="dashboard-student-transactions-field-label" aria-hidden="true">&nbsp;</span>
            <button type="button" className="dashboard-student-transactions-clear" onClick={() => { setStartDate(""); setEndDate(""); }}>
              Clear dates
            </button>
          </div>
        )}
      </section>

      {filteredTransactions.length === 0 ? (
        <p className="dashboard-modal-empty">No transactions match the selected filters.</p>
      ) : (
        <>
          <div className="dashboard-student-transactions-table student-detail-transactions-table">
            <table>
              <thead>
                <tr>
                  <th>Transaction ID</th>
                  <th>Date</th>
                  <th>Time</th>
                  <th>Initial Balance</th>
                  <th>Amount</th>
                  <th>Total Balance</th>
                  <th>Transaction Type</th>
                  <th>Vendor Name</th>
                  <th>{roleLabel} Name</th>
                  <th>Payment Status</th>
                </tr>
              </thead>
              <tbody>
                {pageTransactions.map((transaction) => {
                  const row = getTransactionRow(transaction);

                  return (
                    <tr key={transaction._id || transaction.id}>
                      <td>{row.id}</td>
                      <td>{row.date}</td>
                      <td>{row.time}</td>
                      <td>{row.initialBalance}</td>
                      <td>{row.amount}</td>
                      <td>{row.totalBalance}</td>
                      <td>{row.transactionType}</td>
                      <td>{row.vendorName}</td>
                      <td>{row.studentName}</td>
                      <td>
                        <span className={`transaction-status ${String(row.paymentStatus).toLowerCase()}`}>
                          {row.paymentStatus}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="dashboard-student-transactions-pagination">
            <span>
              Showing {pageTransactions.length} of {filteredTransactions.length} transactions
            </span>
            <div>
              <button
                type="button"
                onClick={handleExportTransactions}
                style={{
                  background: "#2563eb",
                  borderColor: "#2563eb",
                  color: "#ffffff",
                }}
              >
                Export
              </button>
              <button type="button" onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} disabled={visiblePage === 1}>
                Previous
              </button>
              <span>
                Page {visiblePage} of {totalPages}
              </span>
              <button type="button" onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} disabled={visiblePage === totalPages}>
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TransactionDetailsList({ transactions }) {
  if (!transactions.length) {
    return <p className="dashboard-modal-empty">No transactions found.</p>;
  }

  return (
    <div className="dashboard-transaction-list">
      {transactions.map((transaction, index) => {
        const createdAt = transaction.createdAt ? new Date(transaction.createdAt) : null;
        return (
          <article key={transaction._id || index} className="dashboard-transaction-row">
            <div>
              <strong>{transaction.accountHolder?.name || transaction.student?.name || "Wallet top-up"}</strong>
              <span>→</span>
              <strong>{transaction.vendor?.name || `${transaction.accountHolder?.accountType === "customer" ? "Customer" : "Student"} wallet`}</strong>
              <p>{transaction.description || pageTitle(String(transaction.type || "transaction").replaceAll("_", " "))}</p>
            </div>
            <div className="dashboard-transaction-meta">
              <strong>{formatMoney(transaction.amount)}</strong>
              <span className={`transaction-status ${String(transaction.status || "completed").toLowerCase()}`}>
                {transaction.status || "completed"}
              </span>
              <time dateTime={transaction.createdAt}>
                {createdAt
                  ? createdAt.toLocaleString([], {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })
                  : "-"}
              </time>
            </div>
          </article>
        );
      })}
    </div>
  );
}

const exploreViews = [["explore", "Manage Categories"], ["order", "Order Catalogue"], ["orders", "Orders"]];

function availableView(view) {
  if (!orderApiEnabled && (view === "order" || view === "orders")) return "explore";
  return view || "dashboard";
}

function pageTitle(view) {
  return view.charAt(0).toUpperCase() + view.slice(1);
}

function AdminTable({ columns, rows, emptyText }) {
  return (
    <div className="admin-table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length}>{emptyText}</td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr key={`${row[0]}-${rowIndex}`}>
                {row.map((cell, cellIndex) => (
                  <td key={`${cell}-${cellIndex}`}>{cell}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function AdminIcon({ type }) {
  const icons = {
    bell: (
      <>
        <path d="M15 17h5l-1.4-1.4A2 2 0 0 1 18 14.2V11a6 6 0 0 0-12 0v3.2c0 .5-.2 1-.6 1.4L4 17h5" />
        <path d="M10 21h4" />
      </>
    ),
    chart: (
      <>
        <path d="M4 19V5" />
        <path d="M4 19h16" />
        <path d="M8 16v-5" />
        <path d="M12 16V8" />
        <path d="M16 16v-3" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m15 18-6-6 6-6" />,
    clock: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v5l3 2" />
      </>
    ),
    grid: (
      <>
        <rect x="4" y="4" width="6" height="6" rx="1" />
        <rect x="14" y="4" width="6" height="6" rx="1" />
        <rect x="4" y="14" width="6" height="6" rx="1" />
        <rect x="14" y="14" width="6" height="6" rx="1" />
      </>
    ),
    logout: (
      <>
        <path d="M10 17H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4" />
        <path d="m16 17 5-5-5-5" />
        <path d="M21 12H9" />
      </>
    ),
    edit: (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5Z" />
      </>
    ),
    qr: (
      <>
        <rect x="4" y="4" width="5" height="5" rx="1" />
        <rect x="15" y="4" width="5" height="5" rx="1" />
        <rect x="4" y="15" width="5" height="5" rx="1" />
        <path d="M15 15h2v2h-2z" />
        <path d="M20 15v5h-5" />
        <path d="M12 4v3" />
        <path d="M12 12h3" />
        <path d="M12 17v3" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.8 1.8 0 0 0 .4 2l.1.1-2 3.4-.2-.1a1.8 1.8 0 0 0-2 .4l-.1.1h-4l-.1-.1a1.8 1.8 0 0 0-2-.4l-.2.1-2-3.4.1-.1a1.8 1.8 0 0 0 .4-2 1.8 1.8 0 0 0-1.6-1.2H6v-4h.2a1.8 1.8 0 0 0 1.6-1.2 1.8 1.8 0 0 0-.4-2l-.1-.1 2-3.4.2.1a1.8 1.8 0 0 0 2-.4l.1-.1h4l.1.1a1.8 1.8 0 0 0 2 .4l.2-.1 2 3.4-.1.1a1.8 1.8 0 0 0-.4 2 1.8 1.8 0 0 0 1.6 1.2h.2v4h-.2a1.8 1.8 0 0 0-1.6 1.2Z" />
      </>
    ),
    store: (
      <>
        <path d="M4 10h16l-2-5H6l-2 5Z" />
        <path d="M6 10v9h12v-9" />
        <path d="M9 19v-5h6v5" />
      </>
    ),
    students: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3 20a6 6 0 0 1 12 0" />
        <circle cx="17" cy="9" r="2.5" />
        <path d="M15 14.5a5 5 0 0 1 6 4.5" />
      </>
    ),
    swap: (
      <>
        <path d="M7 7h12" />
        <path d="m15 3 4 4-4 4" />
        <path d="M17 17H5" />
        <path d="m9 21-4-4 4-4" />
      </>
    ),
    trend: (
      <>
        <path d="m4 16 6-6 4 4 6-8" />
        <path d="M14 6h6v6" />
      </>
    ),
    trash: (
      <>
        <path d="M4 7h16" />
        <path d="M10 11v6" />
        <path d="M14 11v6" />
        <path d="M6 7l1 14h10l1-14" />
        <path d="M9 7V4h6v3" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M5 21a7 7 0 0 1 14 0" />
      </>
    ),
    wallet: (
      <>
        <path d="M4 7a2 2 0 0 1 2-2h13v14H6a2 2 0 0 1-2-2V7Z" />
        <path d="M4 9h16" />
        <path d="M16 13h4v4h-4a2 2 0 0 1 0-4Z" />
      </>
    ),
    x: (
      <>
        <path d="M6 6l12 12" />
        <path d="M18 6 6 18" />
      </>
    ),
  };

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {icons[type] || icons.grid}
    </svg>
  );
}

export default AdminDashboardPage;
