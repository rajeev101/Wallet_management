import { parseWholeAmount } from '../../../shared/validation.mjs';
import { browserWalletCommand } from '../../../shared/browserWalletCommand.mjs';
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV ? "http://127.0.0.1:5050/api/v1" : "/api/v1");

const getToken = () => sessionStorage.getItem("cpacToken");
export const orderApiEnabled = import.meta.env.VITE_ORDER_API_ENABLED === "true" ||
  (import.meta.env.DEV && import.meta.env.VITE_ORDER_API_ENABLED === undefined);

const request = async (path, payload, options = {}) => {
  const requestOptions = {
    method: options.method || "GET",
    headers: {
      "Content-Type": payload instanceof File ? "image/png" : "application/json",
      Authorization: `Bearer ${getToken()}`,
    },
  };

  if (payload !== undefined) {
    requestOptions.body = payload instanceof File ? payload : JSON.stringify(payload);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, requestOptions);
  const data = await response.json();

  if (!response.ok) {
    if (response.status === 401) {
      sessionStorage.removeItem("cpacToken");
      sessionStorage.removeItem("cpacUserType");
      sessionStorage.removeItem("cpacUser");
    }
    throw new Error(data.message || "Request failed");
  }

  return data;
};

export const getAdminStats = () => request("/admin/stats");
export const deliveryEnabled = import.meta.env.VITE_DP_ENABLED === "true";
export const deliveryRequest = (path, body) => request(`/admin/${path}`, body, { method: body ? "POST" : "GET" });

export async function getOrderCatalog() {
  const [{ categories }, { products, variants }, { inventory }] = await Promise.all(
    ["categories", "products", "inventory"].map(resource => request(`/admin/order/${resource}`))
  );
  return { categories, products, variants, inventory };
}

export const saveOrderRecord = (path, payload, editing) =>
  request(`/admin/order/${path}`, payload, { method: editing ? "PATCH" : "POST" });
export const getStockHistory = (variantId, before) =>
  request(`/admin/order/inventory/${variantId}/movements${before ? `?before=${before}` : ""}`);
export const getOrders = filters => request(`/admin/order/orders?${new URLSearchParams(filters)}`);
export const getOrder = orderNo => request(`/admin/order/orders/${encodeURIComponent(orderNo)}`);

export const getExploreCategories = () => request("/admin/explore/categories");
export const saveExploreCategory = (code, changes) =>
  request(`/admin/explore/categories/${encodeURIComponent(code)}`, changes, { method: "PATCH" });
export const uploadExploreArtwork = file => request("/admin/explore/artwork", file, { method: "POST" });
export const exploreArtwork = key => `${API_BASE_URL}/explore/artwork/${key}`;

export const getAdminStudents = (search = "") =>
  request(`/admin/students${search ? `?search=${encodeURIComponent(search)}` : ""}`);

export const getAdminCustomers = (search = "") =>
  request(`/admin/customers${search ? `?search=${encodeURIComponent(search)}` : ""}`);

export const createAdminCustomer = (payload) => request("/admin/customers", payload, { method: "POST" });

export const deleteAdminCustomer = (id) => request(`/admin/customers/${encodeURIComponent(id)}`, undefined, { method: "DELETE" });

export const verifyAccount = (id) => request(`/admin/accounts/${encodeURIComponent(id)}/verify`, undefined, { method: "PUT" });

export const getAdminVendors = (search = "") =>
  request(`/admin/vendors${search ? `?search=${encodeURIComponent(search)}` : ""}`);

export const createVendor = (payload) =>
  request("/admin/vendors", payload, { method: "POST" });

export const activateVendor = (id) =>
  request(`/admin/vendor/${id}/activate`, undefined, { method: "PUT" });

export const deactivateVendor = (id) =>
  request(`/admin/vendor/${id}/deactivate`, undefined, { method: "PUT" });

export const addMoneyToStudent = (payload) =>
  browserWalletCommand("/admin/add-money", { ...payload, amount: parseWholeAmount(payload.amount) },
    body => request("/admin/add-money", body, { method: "POST" }));

export const getAdminTransactions = (vendorId = "") =>
  request(`/admin/transactions${vendorId ? `?vendorId=${encodeURIComponent(vendorId)}` : ""}`);

export const getAdminWalletRequests = () => request("/admin/wallet/requests");

export const updateWalletRequestStatus = (id, payload) =>
  request(`/admin/wallet/request/${id}`, { ...payload, idempotencyKey: `review-${id}-${payload.status}` }, { method: "PUT" });

export const getNotifications = () => request("/auth/notifications");

export const markNotificationsRead = (ids) =>
  request("/auth/notifications/read", { ids }, { method: "PUT" });

export const clearNotifications = () =>
  request("/auth/notifications", undefined, { method: "DELETE" });

export const getDevices = (filters) => request(`/admin/devices?${new URLSearchParams(filters)}`);
export const getDevice = (id) => request(`/admin/devices/${encodeURIComponent(id)}`);
export const getDeviceHistory = (id, page = 1) => request(`/admin/devices/${encodeURIComponent(id)}/history?page=${page}&limit=10`);
export const getDeviceAttempts = (id, page = 1) => request(`/admin/devices/${encodeURIComponent(id)}/attempts?page=${page}&limit=10`);
export const resetDevice = (id, reason, expectedVersion) => request(`/admin/devices/${encodeURIComponent(id)}/reset`, { reason, expectedVersion }, { method: "POST" });
