import type { AdminStats, LoginResult, Notification, ProfileResult, RequestResult, Result, Role, TransactionResult, User } from '../types';
import { HttpClient } from './http';
import type { MobileLoginDevice } from './installationIdentity';

export interface DeliveryPaymentPreview {
  requestId: string;
  orderNo: string;
  partnerName: string;
  partnerCode: string;
  amount: number;
  currency: 'INR';
  purpose: 'DELIVERY_COLLECTION';
  expiresAt: string;
  paymentEnabled: boolean;
}

export type DeliveryPaymentResult = {
  orderNo: string;
  paymentStatus: 'UNPAID';
} | {
  orderNo: string;
  paymentStatus: 'PAID';
  transaction: { _id: string; amount: number; currency: 'INR'; status: 'completed'; purpose: 'DP_COLLECTION'; createdAt: string };
};

export interface ExploreCard {
  code: string;
  displayName: string;
  description: string;
  iconKey: string;
  imageKey: string | null;
  active: boolean;
}

export interface OrderCategory {
  code: string; name: string; description: string; icon: string; imageKey?: string | null;
}
export interface Pack {
  _id: string; unit: 'g' | 'ml' | 'piece' | 'packet'; packSize: number; price: number; priceVersion: number; available: number;
}
export interface Product {
  code: string; name: string; description: string; images: { imageKey: string; alt: string }[]; variants: Pack[];
}
export interface ShoppingCart {
  version: number; subtotal: number | null;
  items: {
    variantId: string; quantity: number; seenPrice: number; priceChanged: boolean; unavailable: boolean;
    total: number | null; pack: (Pack & { code: string; name: string; imageKey?: string }) | null;
  }[];
}

export interface AddressFields {
  recipientName: string; mobile: string; house: string; streetArea: string; city: string;
  state: string; pincode: string; landmark?: string; type: 'HOME' | 'OFFICE' | 'OTHER';
}
export interface Address extends AddressFields { _id: string; version: number }
export type DeliverySlot = keyof typeof import('../../../shared/deliverySlots.json');
interface OrderSnapshot {
  preferredSlot?: DeliverySlot;
  _id: string;
  delivery: AddressFields;
  items: { variantId: string; productName: string; quantity: number; unitPrice: number; packSize: number; unit: string; lineTotal: number }[];
  totals: { subtotal: number; deliveryCharge: number; payable: number };
}
export interface OrderReview {
  quote: OrderSnapshot & { expiresAt: string; workflow?: 'DP_V1' }; balance: number; merchant: string;
}
export interface OrderSummary {
  preferredSlot?: DeliverySlot;
  deliveryFrom?: string;
  paymentStatus: 'UNPAID' | 'PAID';
  _id: string; orderNo: string; createdAt: string; status: 'PLACED' | 'CONFIRMED' | 'PROCESSING' | 'DELIVERED';
  totals: OrderSnapshot['totals'];
}
export interface OrderReceipt extends OrderSnapshot, OrderSummary {
  paymentId?: string; history: { status: string; at: string }[];
}

export class WalletApi {
  constructor(public readonly http: HttpClient) {}
  explore = () => this.http.request<{ categories: ExploreCard[]; orderHistoryAvailable?: boolean }>('/explore/categories?channel=mobile');
  orderCategories = () => this.http.request<{ categories: OrderCategory[] }>('/order/categories');
  orderProducts = (category: string, cursor?: string) => this.http.request<{ products: Product[]; next: string | null }>(
    `/order/products?category=${encodeURIComponent(category)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  orderProduct = (code: string) => this.http.request<{ product: Product }>(`/order/products/${encodeURIComponent(code)}`);
  cart = () => this.http.request<ShoppingCart>('/order/cart');
  setCartItem = (pack: Pack, quantity: number, version: number) => this.http.request<ShoppingCart>(
    `/order/cart/items/${encodeURIComponent(pack._id)}`, 'PUT', { quantity, version, priceVersion: pack.priceVersion });
  removeCartItem = (id: string, version: number) => this.http.request<ShoppingCart>(`/order/cart/items/${encodeURIComponent(id)}`, 'DELETE', { version });
  clearCart = (version: number) => this.http.request<ShoppingCart>('/order/cart', 'DELETE', { version });
  addresses = () => this.http.request<{ addresses: Address[] }>('/order/addresses');
  saveAddress = (fields: AddressFields, existing?: Address) => this.http.request<{ address: Address }>(
    existing ? `/order/addresses/${existing._id}` : '/order/addresses', existing ? 'PUT' : 'POST', { ...fields, version: existing?.version });
  removeAddress = (address: Address) => this.http.request<{ address: Address }>(`/order/addresses/${address._id}`, 'DELETE', { version: address.version });
  reviewOrder = (cartVersion: number, address: Address, partnerDelivery = false, preferredSlot?: DeliverySlot) =>
    this.http.request<OrderReview>('/order/checkout', 'POST',
      { cartVersion, addressId: address._id, addressVersion: address.version, preferredSlot, ...(partnerDelivery && { workflow: 'DP_V1' }) });
  placeOrder = (checkoutId: string) => this.http.request<{ orderNo: string; paymentStatus: 'UNPAID'; replayed?: boolean }>(
    '/order/orders', 'POST', { checkoutId });
  orders = (before?: string) => this.http.request<{ orders: OrderSummary[]; more: boolean }>(
    `/order/orders${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  orderReceipt = (orderNo: string) => this.http.request<{
    order: OrderReceipt;
    deliveryPartner?: { name?: string; state: string } | null;
  }>(`/order/orders/${encodeURIComponent(orderNo)}`);
  login = (email: string, password: string, accountType: Role, device?: MobileLoginDevice) => this.http.request<LoginResult>('/auth/login', 'POST', { email, password, ...(accountType === 'admin' || accountType === 'vendor' ? { accountType } : {}), ...(device ? { clientType: 'mobile', device } : {}) }, false);
  logout = () => this.http.request<Result>('/auth/logout', 'DELETE');
  signup = (payload: unknown) => this.http.request<ProfileResult>('/auth/signup', 'POST', payload, false);
  forgotPassword = (email: string) => this.http.request<Result>('/auth/forgot-password', 'POST', { email }, false);
  verifyOtp = (email: string, otp: string) => this.http.request<Result & { resetToken: string }>('/auth/verify-otp', 'POST', { email, otp }, false);
  resetPassword = (email: string, newPassword: string, resetToken: string) => this.http.request<Result>('/auth/reset-password', 'POST', { email, newPassword, resetToken }, false);
  profile = () => this.http.request<ProfileResult>('/auth/profile');
  updateProfile = (payload: { name: string; profilePicture: string; email?: string; phone?: string; student_id?: string; samagra_id?: string }) => this.http.request<ProfileResult>('/auth/profile', 'PUT', payload);
  changePassword = (currentPassword: string, newPassword: string) => this.http.request<Result>('/auth/password', 'PUT', { currentPassword, newPassword });
  requestFunds = (amount: number, idempotencyKey: string) => this.http.request<Result>('/auth/wallet/request', 'POST', { amount, idempotencyKey });
  walletRequests = (page = 1, limit = 5) => this.http.request<RequestResult>(`/auth/wallet/requests?page=${page}&limit=${limit}`);
  pay = (payload: { vendorId: string; amount: number; description: string }, idempotencyKey: string) => this.http.request<Result & { transaction?: unknown }>('/auth/pay', 'POST', { ...payload, idempotencyKey });
  transactions = () => this.http.request<TransactionResult>('/auth/transactions');
  vendors = () => this.http.request<Result & { vendors: User[] }>('/auth/vendors');
  vendor = (id: string) => this.http.request<Result & { vendor: User }>(`/auth/vendors/${encodeURIComponent(id)}`);
  previewDelivery = (code: string) => this.http.request<DeliveryPaymentPreview>('/order/delivery-payments/preview', 'POST', { code });
  confirmDelivery = (code: string, requestId: string) => this.http.request<DeliveryPaymentResult>(
    '/order/delivery-payments/confirm', 'POST', { code, requestId, confirmed: true, idempotencyKey: `delivery-${requestId}` });
  deliveryPayment = (orderNo: string) => this.http.request<DeliveryPaymentResult>(`/order/orders/${encodeURIComponent(orderNo)}/payment`);
  notifications = () => this.http.request<Result & { notifications: Notification[]; unreadCount?: number }>('/auth/notifications');
  markNotificationsRead = (ids: string[]) => this.http.request<Result & { unreadCount: number }>('/auth/notifications/read', 'PUT', { ids });
  clearNotifications = () => this.http.request<Result>('/auth/notifications', 'DELETE');
  registerPushDevice = (token: string, platform: 'android' | 'ios') => this.http.request<Result>('/auth/push/devices', 'POST', { token, platform });
  unregisterPushDevice = (token: string) => this.http.request<Result>('/auth/push/devices', 'DELETE', { token });
  adminStats = () => this.http.request<Result & { stats: AdminStats }>('/admin/stats');
  adminStudents = (search = '') => this.http.request<Result & { students: User[] }>(`/admin/students${search ? `?search=${encodeURIComponent(search)}` : ''}`);
  adminCustomers = (search = '') => this.http.request<Result & { customers: User[] }>(`/admin/customers${search ? `?search=${encodeURIComponent(search)}` : ''}`);
  adminVendors = (search = '') => this.http.request<Result & { vendors: User[] }>(`/admin/vendors${search ? `?search=${encodeURIComponent(search)}` : ''}`);
  createVendor = (payload: { name: string; email: string; phone: string; active: boolean }) => this.http.request<ProfileResult>('/admin/vendors', 'POST', payload);
  setVendorActive = (id: string, active: boolean) => this.http.request<Result>(`/admin/vendor/${encodeURIComponent(id)}/${active ? 'activate' : 'deactivate'}`, 'PUT');
  adminTransactions = (vendorId = '') => this.http.request<TransactionResult>(`/admin/transactions${vendorId ? `?vendorId=${encodeURIComponent(vendorId)}` : ''}`);
  adminWalletRequests = () => this.http.request<RequestResult>('/admin/wallet/requests');
  reviewRequest = (id: string, status: 'approved' | 'rejected') => this.http.request<Result>(`/admin/wallet/request/${encodeURIComponent(id)}`, 'PUT', { status, idempotencyKey: `review-${id}-${status}` });
}