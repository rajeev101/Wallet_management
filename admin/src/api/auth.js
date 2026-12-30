const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV ? "http://127.0.0.1:5050/api/v1" : "/api/v1");

const request = async (path, payload, options = {}) => {
  const requestOptions = {
    method: options.method || "POST",
    ...(options.keepalive ? { keepalive: true } : {}),
    headers: {
      "Content-Type": "application/json",
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
  };

  if (payload !== undefined) {
    requestOptions.body = JSON.stringify(payload);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, requestOptions);

  const data = await response.json();

  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/logout") {
      sessionStorage.removeItem("cpacToken");
      sessionStorage.removeItem("cpacUserType");
      sessionStorage.removeItem("cpacUser");
    }
    throw new Error(data.message || "Request failed");
  }

  return data;
};

export const isAdminPortalRole = role => role === "admin" || role === "dp_reviewer";
export const adminLogin = (payload) => request("/auth/login", { ...payload, accountType: "admin" });
export const activateReviewer = payload => request("/auth/reviewer/activate", payload);
export const logoutSession = (token) => request("/auth/logout", undefined, { method: "DELETE", token, keepalive: true });

export const getProfile = (token) =>
  request("/auth/profile", undefined, { method: "GET", token });

export const updateProfile = (payload, token) =>
  request("/auth/profile", payload, { method: "PUT", token });
