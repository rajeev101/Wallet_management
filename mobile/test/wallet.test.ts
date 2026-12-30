import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommonActions, DrawerActions, DrawerRouter, StackActions, StackRouter, TabRouter } from '@react-navigation/routers';
import { currentMonth, filterTransactions, ledgerBalances, loginAllowed, mergeUnique, passwordError, paymentPayload, positiveAmount, roles, signupPayload, summarize, transactionsFor, validVendorId } from '../src/utils/wallet';
import { ApiError, HttpClient } from '../src/services/http';
import { createIdentityStore, type InstallationIdentity } from '../src/services/installationIdentity';
import { WalletApi } from '../src/services/walletApi';
import { requestInitialPermissions, type PermissionAccess } from '../src/services/permissions';
import type { Transaction, User } from '../src/types';

const payer: User = { _id: '111111111111111111111111', name: 'Test Student', email: 'test@example.invalid', accountType: 'student' };
const vendor: User = { _id: '222222222222222222222222', name: 'Test Vendor', email: 'vendor@example.invalid', accountType: 'vendor' };
const transaction = (overrides: Partial<Transaction> = {}): Transaction => ({ _id: 'tx1', amount: 25, type: 'payment', status: 'completed', createdAt: '2026-11-17T10:00:00Z', student: payer, vendor, ...overrides });

test('drawer Back closes the menu before leaving the authenticated wallet', () => {
  const router = DrawerRouter({ initialRouteName: 'WalletScreens' });
  const options = { routeNames: ['WalletScreens'], routeParamList: { WalletScreens: undefined }, routeGetIdList: {} };
  const initial = router.getInitialState(options);
  const opened = router.getStateForAction(initial, DrawerActions.openDrawer(), options)!;
  assert.ok(opened.stale === false);
  assert.ok(opened.history.some(entry => entry.type === 'drawer' && entry.status === 'open'));
  assert.deepEqual(router.getStateForAction(opened, DrawerActions.openDrawer(), options), opened);
  assert.deepEqual(router.getStateForAction(opened, CommonActions.goBack(), options), initial);
  assert.deepEqual(router.getStateForAction(opened, DrawerActions.closeDrawer(), options), initial);
  assert.equal(initial.routes.length, 1);
});

test('drawer wallet navigation returns from detail screens without duplicate stacks', () => {
  for (const role of roles) {
    assert.equal(loginAllowed(role, role), true);
    const router = StackRouter({ initialRouteName: 'Wallet' });
    const options = { routeNames: ['Wallet', 'Notifications', 'TransactionDetail'], routeParamList: {}, routeGetIdList: {} };
    const initial = router.getInitialState(options);
    assert.ok(initial.routes[0]);
    const detail = router.getStateForAction(initial, StackActions.push('TransactionDetail', { transaction: transaction() }), options)!;
    assert.ok(detail.stale === false);
    for (const screen of ['Home', 'Rewards', 'Scan', 'Transactions', 'Profile']) {
      const returned: NonNullable<ReturnType<typeof router.getStateForAction>> = router.getStateForAction(detail, CommonActions.navigate('Wallet', { screen }, { pop: true }), options)!;
      assert.ok(returned.stale === false);
      assert.equal(returned.routes.length, 1);
      assert.ok(returned.routes[0]);
      assert.equal(returned.routes[0].key, initial.routes[0].key);
      assert.deepEqual(returned.routes[0].params, { screen });
    }
  }
});

test('Reward replaces the Add Money tab while funding remains a separate stack screen', () => {
  const tabs = TabRouter({ initialRouteName: 'Home', backBehavior: 'history' });
  const tabOptions = { routeNames: ['Home', 'Rewards', 'Scan', 'Transactions', 'Profile'], routeParamList: {}, routeGetIdList: {} };
  const initialTabs = tabs.getInitialState(tabOptions);
  const reward = tabs.getStateForAction(initialTabs, CommonActions.navigate('Rewards'), tabOptions)!;
  assert.ok(reward.stale === false);
  assert.equal(reward.routes[reward.index]?.name, 'Rewards');
  assert.equal(reward.routes.length, 5);
  assert.equal(reward.routes.some(route => route.name === 'AddMoney'), false);
  assert.equal(tabs.getStateForAction(reward, CommonActions.goBack(), tabOptions)?.index, initialTabs.index);
  const stack = StackRouter({ initialRouteName: 'Wallet' });
  const stackOptions = { routeNames: ['Wallet', 'AddMoney'], routeParamList: {}, routeGetIdList: {} };
  const initialStack = stack.getInitialState(stackOptions);
  const funding = stack.getStateForAction(initialStack, CommonActions.navigate('AddMoney'), stackOptions)!;
  assert.ok(funding.stale === false);
  assert.equal(funding.routes[funding.index]?.name, 'AddMoney');
  assert.deepEqual(stack.getStateForAction(funding, CommonActions.goBack(), stackOptions), initialStack);
});

test('startup permissions request camera then location without repeating saved choices', async () => {
  const calls: string[] = [];
  const granted: PermissionAccess = { granted: true, status: 'granted', canAskAgain: true };
  const pending: PermissionAccess = { granted: false, status: 'undetermined', canAskAgain: true };
  const unavailable = await requestInitialPermissions(['Camera', 'Location'].map(name => ({ name,
    get: async () => pending,
    request: async () => { calls.push(name); return granted; },
  })));
  assert.deepEqual(calls, ['Camera', 'Location']);
  assert.deepEqual(unavailable, []);
  calls.length = 0;
  assert.deepEqual(await requestInitialPermissions([
    { name: 'Camera', get: async () => granted, request: async () => { calls.push('Camera'); return granted; } },
    { name: 'Location', get: async () => ({ granted: false, status: 'denied', canAskAgain: false }), request: async () => { calls.push('Location'); return granted; } },
  ]), ['Location']);
  assert.deepEqual(calls, []);
});

test('camera permission failure does not prevent requesting foreground location', async () => {
  let locationRequested = false;
  assert.deepEqual(await requestInitialPermissions([
    { name: 'Camera', get: async () => { throw new Error('Camera unavailable'); }, request: async () => { throw new Error('Unexpected request'); } },
    { name: 'Location', get: async () => ({ granted: false, status: 'undetermined', canAskAgain: true }), request: async () => { locationRequested = true; return { granted: true, status: 'granted', canAskAgain: true }; } },
  ]), ['Camera']);
  assert.equal(locationRequested, true);
});

test('signup preserves distinct Student/Customer identity fields', () => {
  const form = { name: ' Test ', email: 'TEST@example.invalid ', password: 'password', confirmPassword: 'password', identity: ' ID1 ', whatsappNumber: '9876543210' };
  assert.equal(signupPayload(form, 'student').whatsappNumber, '9876543210');
  assert.equal(signupPayload(form, 'student').student_id, 'ID1');
  for (const identity of ['87654321', '12345678', '00000000', '00001234']) {
    const payload = signupPayload({ ...form, identity }, 'customer');
    assert.equal(payload.samagra_id, identity);
    assert.equal(payload.student_id, undefined);
  }
  for (const identity of ['ABC12345', 'AB12CD34', '1234567', '123456789', '123@5678', '123 5678', 'ID1', '']) assert.throws(() => signupPayload({ ...form, identity }, 'customer'), /Samagra ID/);
  for (const identity of ['', '   ']) assert.throws(() => signupPayload({ ...form, identity }, 'student'), /Student ID is required\./);
  assert.throws(() => signupPayload({ ...form, identity: '' }, 'customer'), /Samagra/);
  assert.throws(() => signupPayload({ ...form, confirmPassword: 'different' }, 'student'), /match/);
});

test('new passwords accept 8-16 characters including letters, digits and symbols without alteration', () => {
  for (const password of ['abcdefgh', '12345678', '@#$%&*!?', 'Ab1@5678', 'Ab1@567890123456', ' Ab1@567']) {
    assert.equal(passwordError(password, password), '');
    assert.equal(signupPayload({ name: 'Test', email: 'test@example.invalid', identity: '00001234', password, confirmPassword: password }, 'customer').password, password);
  }
  for (const password of ['', '1234567', '12345678901234567']) {
    assert.match(passwordError(password, password), /8 and 16/);
    assert.throws(() => signupPayload({ name: 'Test', email: 'test@example.invalid', identity: '00001234', password, confirmPassword: password }, 'customer'), /8 and 16/);
  }
  assert.match(passwordError('Ab1@5678', 'different'), /match/);
});

test('role boundaries preserve Admin and Vendor restrictions', () => {
  assert.deepEqual(roles, ['student', 'customer']);
  assert.equal(loginAllowed('admin', 'admin'), false);
  assert.equal(loginAllowed('admin', 'vendor'), false);
  assert.equal(loginAllowed('student', 'student'), true);
  assert.equal(loginAllowed('customer', 'customer'), true);
  assert.equal(loginAllowed('vendor', 'vendor'), false);
  assert.equal(loginAllowed('student', 'vendor'), false);
  assert.equal(loginAllowed('customer', 'vendor'), false);
  assert.equal(loginAllowed('vendor', 'student'), false);
  assert.equal(loginAllowed('admin', 'student'), false);
  assert.equal(loginAllowed('vendor', 'customer'), false);
  assert.equal(loginAllowed('student', 'customer'), false);
  assert.equal(loginAllowed('customer', 'student'), false);
  assert.equal(loginAllowed('customer', 'admin'), false);
});

test('only the explicit partner checkout opts into dispatch', async () => {
  const requests: unknown[] = [];
  const http = new HttpClient('https://example.invalid', async (_, options) => {
    requests.push(JSON.parse(String(options?.body)));
    return Response.json({ success: true });
  });
  http.token = 'test';
  const api = new WalletApi(http);
  const address = { _id: 'address', version: 4, recipientName: 'Test', mobile: '0000000000', house: '1',
    streetArea: 'Area', city: 'City', state: 'State', pincode: '000000', type: 'HOME' as const };
  await api.reviewOrder(2, address);
  await api.reviewOrder(2, address, true);
  await api.reviewOrder(2, address, false, 'MORNING');
  await api.reviewOrder(2, address, true, 'NIGHT');
  const original = { cartVersion: 2, addressId: 'address', addressVersion: 4 };
  assert.deepEqual(requests, [original, { ...original, workflow: 'DP_V1' },
    { ...original, preferredSlot: 'MORNING' }, { ...original, preferredSlot: 'NIGHT', workflow: 'DP_V1' }]);
});

test('delivery code stays out of vendor lookup and previews without a payment payload', async () => {
  const code = 'MAPA-DP:1:example';
  assert.equal(validVendorId(code), false);
  const calls: { url: string; method?: string; body?: BodyInit | null }[] = [];
  const http = new HttpClient('https://example.invalid', async (input, options) => {
    calls.push({ url: String(input), method: options?.method, body: options?.body });
    return new Response('{"orderNo":"MP-TEST","amount":40}');
  });
  http.token = 'test-token';
  const preview = await new WalletApi(http).previewDelivery(code);
  assert.equal(preview.amount, 40);
  assert.deepEqual(calls, [{ url: 'https://example.invalid/order/delivery-payments/preview', method: 'POST', body: JSON.stringify({ code }) }]);
});

test('delivery confirmation retries the same request and checks the order without submitting another debit', async () => {
  const calls: { url: string; method?: string; body?: BodyInit | null }[] = [];
  const http = new HttpClient('https://example.invalid', async (input, options) => {
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test-token');
    calls.push({ url: String(input), method: options?.method, body: options?.body });
    if (calls.length === 1) throw new Error('Response lost');
    return new Response('{"orderNo":"MP-TEST","paymentStatus":"PAID","transaction":{"_id":"receipt"}}');
  });
  http.token = 'test-token';
  const api = new WalletApi(http);
  const requestId = '1234567890abcdef12345678';
  await assert.rejects(api.confirmDelivery('signed-code', requestId));
  await api.confirmDelivery('signed-code', requestId);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0]?.url, 'https://example.invalid/order/delivery-payments/confirm');
  assert.equal(calls[0]?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]?.body)), {
    code: 'signed-code', requestId, confirmed: true, idempotencyKey: `delivery-${requestId}`,
  });
  await api.deliveryPayment('MP-TEST');
  assert.deepEqual(calls[2], { url: 'https://example.invalid/order/orders/MP-TEST/payment', method: 'GET', body: undefined });
  await api.confirmDelivery('new-code', '1234567890abcdef12345679');
  assert.notEqual(JSON.parse(String(calls[3]?.body)).idempotencyKey, `delivery-${requestId}`);
});

test('payment accepts only positive whole-number amounts and sufficient balance', () => {
  assert.equal(validVendorId(vendor._id), true);
  for (const value of ['0', '-1', 'Infinity', '1e3', '1.001', '', '10.50', '100.25', '100abc', '10.0', '1,000', '+10', ' 10', '9007199254740992']) assert.throws(() => positiveAmount(value));
  assert.throws(() => positiveAmount('1.5', true));
  assert.throws(() => paymentPayload(vendor, '26', 25), /Insufficient/);
  assert.equal(paymentPayload(vendor, '12', 25).amount, 12);
  assert.throws(() => paymentPayload(vendor, '12.50', 25), /whole-number/);
  for (const value of ['10', '100', '5000']) assert.equal(positiveAmount(value), Number(value));
});

test('period filtering uses raw ISO dates and combines status/type/ID filters', () => {
  const items = [transaction(), transaction({ _id: 'tx2', createdAt: '2026-10-01', status: 'failed' })];
  assert.equal(filterTransactions(items, { period: '7d' }, new Date('2026-11-17')).length, 1);
  assert.equal(filterTransactions(items, { search: 'TX1', status: 'completed', type: 'debit' }).length, 1);
  assert.equal(currentMonth(items, new Date('2026-11-17')).length, 1);
});

test('failed and pending transactions never inflate completed money summaries', () => {
  const summary = summarize([transaction(), transaction({ _id: 'tx2', amount: 100, status: 'failed' }), transaction({ _id: 'tx3', amount: 50, type: 'wallet_topup' })]);
  assert.equal(summary.spent, 25);
  assert.equal(summary.added, 50);
  assert.equal(summary.average, 25);
});

test('party aliases and paginated deduplication are preserved', () => {
  assert.equal(transactionsFor([transaction()], payer).length, 1);
  assert.equal(transactionsFor([transaction({ student: undefined, customer: { ...payer, accountType: 'customer' } })], payer).length, 1);
  assert.equal(transactionsFor([transaction()], vendor).length, 1);
  assert.equal(mergeUnique([transaction()], [transaction(), transaction({ _id: 'tx2' })]).length, 2);
});

test('ledger uses recorded balances and labels missing-history reconstruction', () => {
  const balances = ledgerBalances([transaction({ initialBalance: 100, totalBalance: 75 }), transaction({ _id: 'tx2', type: 'wallet_topup', amount: 50, createdAt: '2026-11-18' })]);
  assert.deepEqual(balances.get('tx1'), { before: 100, after: 75, derived: false });
  assert.deepEqual(balances.get('tx2'), { before: 75, after: 125, derived: true });
});

test('uncertain wallet commands reuse their key and do not misreport replays as new purchases', async () => {
  const { walletCommand } = await import('../../shared/walletCommand.mjs');
  let stored: string | null = null;
  let generated = 0;
  const store = {
    get: async () => stored,
    set: async (_scope: string, key: string) => { stored = key; },
    remove: async () => { stored = null; },
    uuid: () => `key-${++generated}`,
  };
  const lost = walletCommand(store, 'payment', async () => { throw new Error('timeout'); });
  assert.equal(walletCommand(store, 'payment', async () => ({ success: true })), lost);
  await assert.rejects(lost, /timeout/);
  await assert.rejects(walletCommand(store, 'payment', async key => {
    assert.equal(key, 'key-1');
    return { success: true, replayed: true };
  }), /already recorded/);
  await walletCommand(store, 'payment', async key => {
    assert.equal(key, 'key-2');
    return { success: true };
  });
});

test('HTTP service preserves methods, payloads, query encoding and Bearer contracts', async () => {
  const calls: { url: string; options?: RequestInit }[] = [];
  const transport: typeof fetch = async (input, options) => { calls.push({ url: String(input), options }); return new Response(JSON.stringify({ success: true }), { status: 200 }); };
  const http = new HttpClient('https://example.invalid/api/v1', transport);
  http.token = 'test-token';
  const api = new WalletApi(http);
  await api.login(payer.email, 'password', 'admin');
  await api.pay(paymentPayload(vendor, '5', 10), 'test-command-key');
  await api.reviewRequest('tx1', 'approved');
  await api.adminStudents('A & B');
  await api.resetPassword(payer.email, 'newpassword', 'reset-grant');
  assert.equal(JSON.parse(calls[0]!.options!.body as string).accountType, 'admin');
  assert.equal((calls[0]!.options!.headers as Record<string, string>).Authorization, undefined);
  assert.equal((calls[1]!.options!.headers as Record<string, string>).Authorization, 'Bearer test-token');
  assert.equal(calls[2]!.options!.method, 'PUT');
  assert.equal(JSON.parse(calls[1]!.options!.body as string).idempotencyKey, 'test-command-key');
  assert.equal(JSON.parse(calls[2]!.options!.body as string).idempotencyKey, 'review-tx1-approved');
  assert.equal(calls[3]!.url, 'https://example.invalid/api/v1/admin/students?search=A%20%26%20B');
  assert.equal(JSON.parse(calls[4]!.options!.body as string).resetToken, 'reset-grant');
});

test('cart changes send absolute quantity and versions, not client prices', async () => {
  const calls: { url: string; method?: string; body: unknown }[] = [];
  const http = new HttpClient('https://example.invalid', async (input, options) => {
    calls.push({ url: String(input), method: options?.method, body: JSON.parse(String(options?.body)) });
    return new Response('{"items":[],"version":4,"subtotal":0}');
  });
  http.token = 'test-token';
  const api = new WalletApi(http);
  await api.setCartItem({ _id: 'pack', priceVersion: 2, price: 30, unit: 'g', packSize: 250, available: 4 }, 3, 1);
  await api.removeCartItem('pack', 2);
  await api.clearCart(3);
  assert.deepEqual(calls, [
    { url: 'https://example.invalid/order/cart/items/pack', method: 'PUT', body: { quantity: 3, version: 1, priceVersion: 2 } },
    { url: 'https://example.invalid/order/cart/items/pack', method: 'DELETE', body: { version: 2 } },
    { url: 'https://example.invalid/order/cart', method: 'DELETE', body: { version: 3 } },
  ]);
});

test('unpaid placement retries send only the same checkout ID', async () => {
  const requests: unknown[] = [];
  const http = new HttpClient('https://example.invalid', async (input, options) => {
    requests.push({ url: String(input), body: JSON.parse(String(options?.body)) });
    if (requests.length === 1) throw new Error('Response lost');
    return new Response('{"orderNo":"MP-TEST","paymentStatus":"UNPAID","replayed":true}');
  });
  http.token = 'test-token';
  const api = new WalletApi(http);
  await assert.rejects(api.placeOrder('quote-1'));
  assert.equal((await api.placeOrder('quote-1')).orderNo, 'MP-TEST');
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[0], { url: 'https://example.invalid/order/orders',
    body: { checkoutId: 'quote-1' } });
});

test('only protected current-token 401 invalidates a session', async () => {
  const http = new HttpClient('https://example.invalid', async () => new Response('{"message":"Expired"}', { status: 401 }));
  http.token = 'token';
  let invalidations = 0;
  http.onUnauthorized = () => { invalidations += 1; };
  await assert.rejects(http.request('/auth/login', 'POST', {}, false));
  assert.equal(invalidations, 0);
  await assert.rejects(http.request('/auth/profile'));
  assert.equal(invalidations, 1);
});

test('malformed proxy responses, network failures and timeouts surface safe errors', async () => {
  const proxy = new HttpClient('https://example.invalid', async () => new Response('<html>bad gateway</html>', { status: 502 }));
  await assert.rejects(proxy.request('/login', 'POST', {}, false), /unexpected response/);
  const offline = new HttpClient('https://example.invalid', async () => { throw new TypeError('Network failed'); });
  await assert.rejects(offline.request('/login', 'POST', {}, false), /internet connection/);
  const timeout = new HttpClient('https://example.invalid', async (_input, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('abort')))), 5);
  await assert.rejects(timeout.request('/login', 'POST', {}, false), /timed out/);
});

test('installation identity persists across restarts and concurrent reads without logout rotation', async () => {
  let saved: string | null = null;
  let generations = 0;
  const storage = { get: async () => saved, set: async (value: string) => { saved = value; } };
  const generate = async (): Promise<InstallationIdentity> => { generations += 1; return { id: '12345678-1234-4123-8123-123456789abc', credential: 'a'.repeat(64) }; };
  const identity = createIdentityStore(storage, generate);
  const [first, concurrent] = await Promise.all([identity(), identity()]);
  assert.deepEqual(first, concurrent); assert.equal(generations, 1);
  assert.deepEqual(await createIdentityStore(storage, generate)(), first);
  assert.equal(generations, 1);
});

test('corrupted secure device identity is not silently replaced', async () => {
  let generated = false;
  const read = createIdentityStore({ get: async () => '{invalid', set: async () => {} }, async () => { generated = true; return { id: '', credential: '' }; });
  await assert.rejects(read(), /contact admin/);
  assert.equal(generated, false);
});

test('mobile login sends device metadata and retains structured device errors', async () => {
  const device = { id: '12345678-1234-4123-8123-123456789abc', credential: 'a'.repeat(64), name: 'Phone', platform: 'ios' as const, osVersion: '18', appVersion: '1.0.2' };
  let payload: Record<string, unknown> = {};
  const http = new HttpClient('https://example.invalid', async (_input, options) => {
    payload = JSON.parse(options!.body as string);
    return new Response(JSON.stringify({ success: false, code: 'DEVICE_ALREADY_REGISTERED', message: 'Your account is already registered on another device. Please contact admin.' }), { status: 403 });
  });
  await assert.rejects(new WalletApi(http).login(payer.email, 'password', 'student', device), failure => failure instanceof ApiError && failure.code === 'DEVICE_ALREADY_REGISTERED' && /contact admin/.test(failure.message));
  assert.equal(payload.clientType, 'mobile'); assert.deepEqual(payload.device, device); assert.equal(payload.accountType, undefined);
});

test('device storage failures fail closed before an identity is returned', async () => {
  let generated = false;
  const blocked = createIdentityStore({ get: async () => { throw new Error('Keychain locked'); }, set: async () => {} }, async () => { generated = true; return { id: '', credential: '' }; });
  await assert.rejects(blocked(), /Keychain locked/); assert.equal(generated, false);
  const identity = { id: '12345678-1234-4123-8123-123456789abc', credential: 'a'.repeat(64) };
  const unwritable = createIdentityStore({ get: async () => null, set: async () => { throw new Error('Storage unavailable'); } }, async () => identity);
  await assert.rejects(unwritable(), /Storage unavailable/);
});

test('a cleared installation receives a new identity instead of reusing an account binding', async () => {
  let saved: string | null = null;
  const storage = { get: async () => saved, set: async (value: string) => { saved = value; } };
  const first = { id: '12345678-1234-4123-8123-123456789abc', credential: 'a'.repeat(64) };
  assert.deepEqual(await createIdentityStore(storage, async () => first)(), first);
  saved = null;
  const replacement = { id: '87654321-4321-4123-8123-123456789abc', credential: 'b'.repeat(64) };
  assert.deepEqual(await createIdentityStore(storage, async () => replacement)(), replacement);
});
