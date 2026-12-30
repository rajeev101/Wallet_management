import { useEffect, useRef, useState } from "react";
import "./App.css";
import AdminDashboardPage from "./page/AdminDashboardPage";
import AdminLoginPage from "./page/AdminLoginPage";
import AccessDeniedPage from "./page/AccessDeniedPage";
import { getProfile, isAdminPortalRole, logoutSession } from "./api/auth";
import DeliveryManagement from "./components/common/DeliveryManagement";
import { getClientUrl } from "./utils/clientUrl";

const isClientRoute = () => /^\/(vendor|student|customer)(\/|$)/.test(window.location.pathname);

const getPrefix = () => (window.location.pathname.startsWith("/admin") ? "/admin" : "");

const getCleanPath = (pathname) => {
  const withoutPrefix = pathname.replace(/^\/admin/, "");
  return withoutPrefix || "/";
};

const pagePaths = {
  "admin-login": "/login",
  "admin-dashboard": "/dashboard",
  denied: "/access-denied",
};

const getUserDashboardPath = (accountType) =>
  accountType === "vendor" ? "/vendor/dashboard" : accountType === "customer" ? "/customer/dashboard" : "/student/dashboard";

const pathPages = Object.entries(pagePaths).reduce((acc, [page, path]) => {
  acc[path] = page;
  return acc;
}, {});

function App() {
  useEffect(() => {
    if (isClientRoute()) {
      window.location.replace(getClientUrl(window.location.pathname + window.location.search));
    }
  }, []);
  const [authStatus, setAuthStatus] = useState(() =>
    sessionStorage.getItem("cpacToken") ? "loading" : "unauthenticated"
  );
  const [page, setPage] = useState(() => {
    const cleanPath = getCleanPath(window.location.pathname);
    const pathPage = pathPages[cleanPath];
    const token = sessionStorage.getItem("cpacToken");
    const accountType = sessionStorage.getItem("cpacUserType");

    if (pathPage) {
      return pathPage;
    }

    if (!token) {
      return "admin-login";
    }

    return isAdminPortalRole(accountType) ? "admin-dashboard" : "denied";
  });
  const pageRef = useRef(page);

  useEffect(() => {
    let active = true;
    const token = sessionStorage.getItem("cpacToken");
    if (isClientRoute() || !token || authStatus === "authenticated" || authStatus === "denied") {
      return () => { active = false; };
    }
    getProfile(token).then(({ user }) => {
      if (!active) return;
      if (!user || !["student", "customer", "vendor"].includes(user.accountType) && !isAdminPortalRole(user.accountType)) throw new Error("Invalid session");
      sessionStorage.setItem("cpacUser", JSON.stringify(user));
      sessionStorage.setItem("cpacUserType", user.accountType);
      if (!isAdminPortalRole(user.accountType)) {
        setAuthStatus("denied");
        const targetPath = getUserDashboardPath(user.accountType);
        window.location.assign(getClientUrl(targetPath));
        return;
      }
      setAuthStatus("authenticated");
      const cleanPath = getCleanPath(window.location.pathname);
      if (cleanPath !== pagePaths["admin-dashboard"]) {
        window.history.replaceState({}, "", `${getPrefix()}${pagePaths["admin-dashboard"]}`);
        setPage("admin-dashboard");
      }
    }).catch(() => {
      if (!active) return;
      sessionStorage.removeItem("cpacToken");
      sessionStorage.removeItem("cpacUserType");
      sessionStorage.removeItem("cpacUser");
      setAuthStatus("unauthenticated");
      setPage((currentPage) => currentPage === "admin-dashboard" ? "admin-login" : currentPage);
    });
    return () => { active = false; };
  }, [authStatus, page]);

  const navigate = (nextPage) => {
    const token = sessionStorage.getItem("cpacToken");
    const accountType = sessionStorage.getItem("cpacUserType");
    let resolvedPage = nextPage;

    if (nextPage === "login") {
      resolvedPage = "admin-login";
    }

    if (nextPage === "dashboard") {
      if (isAdminPortalRole(accountType)) {
        resolvedPage = "admin-dashboard";
      } else {
        window.location.href = getClientUrl(getUserDashboardPath(accountType));
        return;
      }
    }

    if (nextPage === "admin-dashboard") {
      if (!token) {
        resolvedPage = "admin-login";
      } else if (!isAdminPortalRole(accountType)) {
        window.location.assign(getClientUrl(getUserDashboardPath(accountType)));
        return;
      } else {
        try {
          const user = JSON.parse(sessionStorage.getItem("cpacUser") || "null");
          if (isAdminPortalRole(user?.accountType)) setAuthStatus("authenticated");
        } catch {
          resolvedPage = "admin-login";
        }
      }
    }

    const prefix = getPrefix();
    const targetPath = pagePaths[resolvedPage] || "/login";
    const historyState = resolvedPage === "admin-dashboard"
      ? { adminView: "dashboard", adminRoute: resolvedPage }
      : { adminRoute: resolvedPage };
    if (resolvedPage === "admin-dashboard" && pageRef.current === "admin-login") {
      window.history.replaceState(historyState, "", `${prefix}${targetPath}`);
    } else {
      window.history.pushState(historyState, "", `${prefix}${targetPath}`);
    }
    setPage(resolvedPage);
    pageRef.current = resolvedPage;
  };

  useEffect(() => {
    const handlePopState = () => {
      const cleanPath = getCleanPath(window.location.pathname);
      const nextPage = pathPages[cleanPath] || "admin-login";
      setPage(nextPage);
      pageRef.current = nextPage;
    };

    window.addEventListener("popstate", handlePopState);

    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const token = sessionStorage.getItem("cpacToken");
  const accountType = sessionStorage.getItem("cpacUserType");

  if (isClientRoute() || (token && authStatus === "loading")) {
    return <div role="status" aria-live="polite">Loading your account…</div>;
  }

  if (authStatus === "denied" || (page === "admin-dashboard" && token && !isAdminPortalRole(accountType))) {
    return <AccessDeniedPage setPage={navigate} />;
  }

  if (page === "admin-dashboard" && (!token || authStatus !== "authenticated")) {
    return token ? <AccessDeniedPage setPage={navigate} /> : <AdminLoginPage setPage={navigate} />;
  }

  switch (page) {
    case "admin-dashboard":
      if (accountType === "dp_reviewer") {
        const logout = () => {
          void logoutSession(token).catch(error => console.error("Reviewer logout failed:", error.message));
          sessionStorage.removeItem("cpacToken");
          sessionStorage.removeItem("cpacUserType");
          sessionStorage.removeItem("cpacUser");
          setAuthStatus("unauthenticated");
          navigate("admin-login");
        };
        return <main className="admin-main">
          <button onClick={logout}>Logout</button>
          <h1>Delivery funding review</h1>
          <DeliveryManagement />
        </main>;
      }
      return <AdminDashboardPage setPage={navigate} />;

    case "denied":
      return <AccessDeniedPage setPage={navigate} />;

    default:
      return <AdminLoginPage setPage={navigate} />;
  }
}

export default App;
