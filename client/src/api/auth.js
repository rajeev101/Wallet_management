import { parseWholeAmount } from '../../../shared/validation.mjs';
import { browserWalletCommand } from '../../../shared/browserWalletCommand.mjs';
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

export const loginUser = (payload) => request("/auth/login", payload);
export const logoutSession = (token) => request("/auth/logout", undefined, { method: "DELETE", token, keepalive: true });

export const signupUser = (payload) => request("/auth/signup", payload);

export const forgotPassword = (payload) => request("/auth/forgot-password", payload);

export const verifyOtp = (payload) => request("/auth/verify-otp", payload);

export const resetPassword = (payload) => request("/auth/reset-password", payload);

export const getProfile = (token) =>
  request("/auth/profile", undefined, { method: "GET", token });

export const updateProfile = (payload, token) =>
  request("/auth/profile", payload, { method: "PUT", token });

export const changePassword = (payload, token) =>
  request("/auth/password", payload, { method: "PUT", token });

export const createWalletRequest = (payload, token) =>
  browserWalletCommand("/auth/wallet/request", { ...payload, amount: parseWholeAmount(payload.amount) },
    body => request("/auth/wallet/request", body, { method: "POST", token }));

export const getWalletRequests = (token, page = 1, limit = 5) =>
  request(`/auth/wallet/requests?page=${page}&limit=${limit}`, undefined, { method: "GET", token });

export const makePayment = (payload, token) =>
  browserWalletCommand("/auth/pay", { ...payload, amount: parseWholeAmount(payload.amount) },
    body => request("/auth/pay", body, { method: "POST", token }));

export const getMyTransactions = (token) =>
  request("/auth/transactions", undefined, { method: "GET", token });

export const getApprovedVendors = (token) =>
  request("/auth/vendors", undefined, { method: "GET", token });

export const getVendorById = (id, token) =>
  request(`/auth/vendors/${id}`, undefined, { method: "GET", token });

export const getNotifications = (token) =>
  request("/auth/notifications", undefined, { method: "GET", token });

export const markNotificationsRead = (token, ids) =>
  request("/auth/notifications/read", { ids }, { method: "PUT", token });

export const clearNotifications = (token) =>
  request("/auth/notifications", undefined, { method: "DELETE", token });
