import React, { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import QRCode from 'react-native-qrcode-svg';
import Feather from '@expo/vector-icons/Feather';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import PartnerLogin from './PartnerLogin';
import { deliveryDate, deliveryDateTime as when } from '../src/utils/deliveryDate';
import deliverySlots from '../../shared/deliverySlots.json';
import { getLoginDevice } from '../src/services/deviceIdentity';
import { ApiError, HttpClient } from '../src/services/http';
import { PartnerSession } from './session';
import { localDeliveryQA } from '../src/services/localDeliveryQA';

const base = process.env.EXPO_PUBLIC_DP_API_URL;
if (!base || !(base.startsWith('https://') || localDeliveryQA(base) || (__DEV__ && base.startsWith('http://')))) {
  throw new Error('Configure EXPO_PUBLIC_DP_API_URL with the API base including /api/v1. Releases require HTTPS.');
}
const key = 'mapa.dp.refresh';
const api = new PartnerSession(new HttpClient(`${base.replace(/\/$/, '')}/dp`), getLoginDevice, {
  read: () => SecureStore.getItemAsync(key),
  write: value => value ? SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY })
    : SecureStore.deleteItemAsync(key),
});
type Profile = { name: string; email: string; phone: string; partnerCode: string; availability: string };
type Line = { variantId: string; productName: string; packSize: number; unit: string; quantity: number };
type Order = { orderNo: string; deliveryFrom?: string; totals: { payable: number }; items: Line[]; merchantId: { name: string };
  preferredSlot?: keyof typeof deliverySlots;
  delivery?: { recipientName: string; mobile: string; house: string; streetArea: string; landmark?: string; city: string; state: string; pincode: string } };
type Job = { version: number; assignment: { _id: string; state: string; orderId: Order };
  settlement: { vendorState: string; customerState: string; vendorTxId?: string } };
type Vendor = { vendorName: string; vendorId: string; amount: number; balance: number; version: number };
type Code = { code: string; expiresAt: string; version: number };
type Payment = { paymentStatus: string; version?: number; transaction?: { _id: string; status: string; amount: number; purpose: string } };
type Message = { _id: string; text: string; isRead: boolean; createdAt: string };
type Transfer = { _id: string; direction: string; amount: number; purpose: string; createdAt: string };
type Drop = { assignmentId: string; handedOverAt: string; order: { _id: string; orderNo: string; totals: { payable: number } } };
const tabs = ['Today', 'Wallet', 'History', 'Inbox', 'Profile'] as const;
type Tab = typeof tabs[number];
const icons = { Today: 'home', Wallet: 'credit-card', History: 'clock', Inbox: 'bell', Profile: 'user' } as const;
const stages: Record<string, string> = {
  ASSIGNED: 'New offer', ACCEPTED: 'Accepted', COLLECTING: 'At the vendor', BLOCKED: 'Confirm complete pickup',
  COLLECTED: 'Out for delivery', AWAITING_CUSTOMER_PAYMENT: 'Waiting for payment', PAYMENT_CONFIRMED: 'Ready for handover',
};
const purposes: Record<string, string> = {
  DP_INITIAL: 'Opening credit', DP_ADDITIONAL: 'Wallet credit', DP_VENDOR: 'Vendor purchase', DP_COLLECTION: 'Customer payment',
};
const inr = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Unexpected delivery error.';

function DeliveryArt() {
  return <Svg width={112} height={96} viewBox="0 0 140 120">
    <Circle cx={77} cy={59} r={53} fill="#134e54" />
    <Path d="M5 99H136M3 58H24M12 68H29M111 19H124" stroke="#81eac3" strokeWidth={3} strokeLinecap="round" />
    <Path d="M97 12a15 15 0 0 1 15 15q0 9-15 24Q82 36 82 27a15 15 0 0 1 15-15" fill="#ffbc55" />
    <Circle cx={97} cy={27} r={6} fill="#123744" />
    <Rect x={29} y={36} width={39} height={32} rx={5} fill="#ffbc55" />
    <Path d="M48 36V49" stroke="#fff1c9" strokeWidth={8} />
    {[40, 108].map(x => <Circle key={x} cx={x} cy={87} r={12} fill="#132a3e" stroke="#fff" strokeWidth={6} />)}
    <Path d="M18 83Q19 65 39 65H69L74 76H82L92 55H104L115 70Q99 68 93 86H61Q55 68 34 74L24 83Z" fill="#53dfac" />
    <Path d="M98 60L91 47H80M29 65H69" stroke="white" strokeWidth={5} strokeLinecap="round" />
  </Svg>;
}

function Button({ title, onPress, secondary, disabled }: {
  title: string; onPress: () => void; secondary?: boolean; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.button, secondary && s.light, (disabled || pressed) && s.dim]}>
    <Text style={[s.label, secondary && s.ink]}>{title}</Text>
  </Pressable>;
}

function PaymentCode({ value }: { value: Code }) {
  const { width } = useWindowDimensions();
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.ceil((Date.parse(value.expiresAt) - now) / 1000);
  return left > 0 ? <View style={s.qr}>
    <QRCode value={value.code} size={Math.min(320, width - 110)} quietZone={14} />
    <Text>Ask the customer to scan · {left}s remaining</Text>
  </View> : <Text>Code expired. Check payment before replacing.</Text>;
}

export default function App() {
  const [profile, setProfile] = useState<Profile>();
  const [balance, setBalance] = useState<number>();
  const [tab, setTab] = useState<Tab>('Today');
  const [job, setJob] = useState<Job>();
  const [vendor, setVendor] = useState<Vendor>();
  const [payment, setPayment] = useState<Payment>();
  const [qr, setQr] = useState<Code>();
  const [reason, setReason] = useState('');
  const [camera, setCamera] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [messages, setMessages] = useState<Message[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [drops, setDrops] = useState<Drop[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [restorePending, setRestorePending] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const lock = useRef(false);
  const started = useRef(false);
  const assignment = job?.assignment;
  const order = assignment?.orderId;
  const address = order?.delivery;
  const state = assignment?.state;
  const path = `/assignments/${assignment?._id}`;

  function clearJob() {
    setJob(undefined); setVendor(undefined); setPayment(undefined); setQr(undefined);
    setReason(''); setCamera(false);
  }
  function clearUser() {
    setRestorePending(false);
    clearJob(); setProfile(undefined);
    setTransfers([]); setDrops([]); setMessages([]); setBalance(undefined); setCursor(undefined); setTab('Today');
  }
  async function run(work: () => Promise<void>, silent = false) {
    if (lock.current) return;
    lock.current = true;
    if (!silent) { setBusy(true); setNotice(''); }
    try {
      await work();
      setError('');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401 && failure.code !== 'DP_ACCESS_EXPIRED') {
        clearUser();
        await api.clear().catch(err => setNotice(errorText(err)));
      }
      setError(errorText(failure));
    } finally { lock.current = false; setBusy(false); }
  }
  async function load(view: Tab, before?: string) {
    setTab(view);
    setCursor(undefined);
    if (!before) { clearJob(); setTransfers([]); setDrops([]); setMessages([]); }
    const { partner } = await api.request<{ partner: Profile }>('/me');
    setProfile(partner);
    setBalance((await api.request<{ balance: number }>('/wallet')).balance);
    if (view === 'Today') {
      const list = await api.request<{ assignments: { _id: string }[] }>('/assignments');
      const active = list.assignments[0];
      if (active) {
        const url = `/assignments/${active._id}`;
        const detail = await api.request<Job>(url);
        setJob(detail);
        if (detail.assignment.state === 'PAYMENT_CONFIRMED') setPayment(await api.request<Payment>(`${url}/payment-status`));
      }
    } else if (view === 'Wallet') {
      const result = await api.request<{ transactions: Transfer[]; nextCursor?: string }>(
        `/transactions${before ? `?cursor=${encodeURIComponent(before)}` : ''}`);
      setTransfers(result.transactions); setCursor(result.nextCursor);
    } else if (view === 'History') {
      const result = await api.request<{ deliveries: Drop[]; more: boolean }>(`/assignments/history${before ? `?before=${before}` : ''}`);
      setDrops(result.deliveries); setCursor(result.more ? result.deliveries.at(-1)?.order._id : undefined);
    } else if (view === 'Inbox') {
      setMessages((await api.request<{ notifications: Message[] }>('/notifications')).notifications);
    }
  }
  function resumeSession() {
    void run(async () => {
      if (await api.restore()) await load('Today');
      setRestorePending(false);
    });
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    resumeSession();
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', mode => {
      setForeground(mode === 'active');
      if (mode !== 'active') { setCamera(false); setQr(undefined); }
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!foreground || state !== 'AWAITING_CUSTOMER_PAYMENT') return;
    const timer = setInterval(() => void run(async () => {
      const status = await api.request<Payment>(`${path}/payment-status`);
      if (status.paymentStatus === 'PAID' || (status.version !== undefined && status.version !== job?.version)) await load('Today');
      else if (qr && Date.parse(qr.expiresAt) <= Date.now()) setQr(undefined);
    }, true), 5000);
    return () => clearInterval(timer);
  }, [state, path, foreground, qr, job?.version]);

  function command(action: string, body: object = {}) {
    void run(async () => {
      if (!job) throw new Error('Refresh the assignment.');
      const expectedVersion = job.version;
      const idempotencyKey = action === 'vendor-payment' || action === 'handover' || action === 'collection'
        ? `${action}-${job.assignment._id}-${expectedVersion}` : randomUUID();
      setCamera(false); setVendor(undefined); setQr(undefined);
      try {
        const result = await api.request<Partial<Code>>(`${path}/${action}`, 'POST', { expectedVersion, idempotencyKey, ...body });
        if (action === 'payment-requests') {
          if (!result.code || !result.expiresAt || result.version === undefined) throw new Error('Refresh and request a replacement code.');
          setQr({ code: result.code, expiresAt: result.expiresAt, version: result.version });
          setJob({ ...job, version: result.version, assignment: { ...job.assignment, state: 'AWAITING_CUSTOMER_PAYMENT' },
            settlement: { ...job.settlement, customerState: 'TOKEN_GENERATED' } });
          return;
        }
      } catch (failure) {
        clearJob();
        if (failure instanceof ApiError && failure.status === 401) throw failure;
        throw new Error(`${errorText(failure)} Refresh the assignment before continuing.`);
      }
      clearJob();
      await load('Today');
      if (action === 'handover') setNotice('Delivery recorded. Your history has been updated.');
    });
  }
  const loggedIn = Boolean(profile);
  const receipt = payment?.transaction;
  const ready = payment?.paymentStatus === 'PAID' && receipt?.status === 'completed' &&
    receipt.purpose === 'DP_COLLECTION' && receipt.amount === order?.totals.payable && !!receipt._id;
  return <SafeAreaProvider><SafeAreaView style={s.safe}>
    {foreground && <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
      <View style={s.hero}>
        <View style={s.heroRow}>
          <View style={{ flex: 1, gap: 8 }}>
            <Text style={s.tag}>MA-PA  /  DELIVERY</Text>
            <Text style={s.title}>{profile ? profile.name : 'Delivery partner'}</Text>
            <Text style={s.caption}>{profile ? `${profile.partnerCode} · ${profile.availability.replace('_', ' ')}` : 'Pickup to doorstep'}</Text>
          </View>
          <DeliveryArt />
        </View>
        {profile && <View style={s.wallet}>
          <Feather name="credit-card" color="#8df0c6" size={20} />
          <Text style={[s.caption, { flex: 1 }]}>Wallet balance</Text>
          <Text style={s.amount}>{balance === undefined ? '…' : inr(balance)}</Text>
        </View>}
      </View>
      {error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {notice && <Text style={s.heading}>{notice}</Text>}
      {busy && <Text>Updating…</Text>}
      <View pointerEvents={busy ? 'none' : 'auto'} style={s.stack}>
        {!loggedIn && restorePending && !busy && <View style={s.card}>
          <Text style={s.heading}>Could not restore your session</Text>
          <Button title="Retry connection" onPress={resumeSession} />
          <Button secondary title="Sign out" onPress={() => run(async () => { try { await api.logout(); } finally { clearUser(); } })} />
        </View>}
        {!loggedIn && !restorePending && <PartnerLogin busy={busy} onLogin={(email, password, grant) => run(async () => {
          await api.login(email, password, grant);
          await load('Today');
        })} />}
        {profile && <>
          <View style={s.heroRow}>
            <Text style={s.section}>{tab === 'Today' ? 'Today’s deliveries' : tab}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Refresh ${tab}`} style={s.refresh} onPress={() => run(() => load(tab))}>
              <Feather name="refresh-cw" size={18} color="#007761" />
            </Pressable>
          </View>
          {tab === 'Today' && !job && !busy && !error && <View style={s.card}>
            <Feather name="package" size={32} color="#007761" />
            <Text style={s.heading}>{profile.availability === 'AVAILABLE' ? 'Waiting for an assignment' : 'Ready to deliver?'}</Text>
            <Button title={profile.availability === 'AVAILABLE' ? 'Go off duty' : 'Go available'} onPress={() => run(async () => {
              await api.request('/availability', 'PATCH', { availability: profile.availability === 'AVAILABLE' ? 'OFF_DUTY' : 'AVAILABLE' });
              await load('Today');
            })} />
            <Text style={s.muted}>Tap refresh to check for a new offer from dispatch.</Text>
          </View>}
          {job && order && <View style={s.card}>
            <Text style={s.heading}>{order.orderNo} · {inr(order.totals.payable)}</Text>
            <Text style={s.stage}>{stages[job.assignment.state] || state}</Text>
            {order.deliveryFrom && <Text style={s.heading}>Target: {deliveryDate(order.deliveryFrom)} (IST) or earlier</Text>}
            {order.preferredSlot && <Text style={s.heading}>Preferred: {deliverySlots[order.preferredSlot]} IST</Text>}
            <Text style={s.heading}>{order.merchantId.name}</Text>
            {order.items.map(line => <View key={line.variantId}>
              <Text>{line.quantity} × {line.productName} · {line.packSize} {line.unit}</Text>
            </View>)}
            {address && <Text>{[address.recipientName, address.mobile, address.house, address.streetArea, address.landmark,
              address.city, address.state, address.pincode].filter(Boolean).join(', ')}</Text>}
            {state === 'ASSIGNED' && <>
              <Button title="Accept assignment" onPress={() => command('accept')} />
              <TextInput style={s.input} placeholder="Reason if declining" value={reason} onChangeText={setReason} maxLength={250} />
              <Button title="Decline" secondary disabled={!reason.trim()} onPress={() => command('decline', { reason })} />
            </>}
            {state === 'ACCEPTED' && <Button title="Start vendor collection" onPress={() => command('start-collection')} />}
            {(state === 'COLLECTING' || state === 'BLOCKED') && job.settlement.vendorState === 'SUCCESS' && <>
              <Text>Vendor paid · {job.settlement.vendorTxId}</Text>
              <Text>Confirm only after receiving all the items listed above. The vendor has already been paid.</Text>
              <Button title="Confirm pickup" onPress={() => command('collection')} />
            </>}
            {state === 'COLLECTING' && job.settlement.vendorState !== 'SUCCESS' && <>
              {!camera && <Button title="Scan vendor QR" onPress={() => run(async () => {
                if (!permission?.granted && !(await requestPermission()).granted) throw new Error('Enable camera access in settings.');
                setVendor(undefined); setCamera(true);
              })} />}
              {camera && <CameraView style={{ height: 270 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onMountError={e => { setCamera(false); setError(e.message); }}
                onBarcodeScanned={scan => run(async () => {
                  setCamera(false);
                  if (!/^[a-f0-9]{24}$/.test(scan.data)) throw new Error('Scan the vendor ID code.');
                  setVendor(await api.request<Vendor>(`${path}/vendor-preview`, 'POST', { vendorId: scan.data }));
                })} />}
              {vendor && <><Text>{vendor.vendorName} · Wallet {inr(vendor.balance)}</Text>
                <Button title={`Confirm & pay vendor ${inr(vendor.amount)}`} disabled={vendor.version !== job.version}
                  onPress={() => command('vendor-payment', { vendorId: vendor.vendorId, confirmed: true })} /></>}
            </>}
            {(state === 'COLLECTED' || state === 'AWAITING_CUSTOMER_PAYMENT') && <>
              <Text>Do not hand over goods until payment is verified.</Text>
              {qr && <PaymentCode value={qr} />}
              <Button title={job.settlement.customerState === 'TOKEN_GENERATED' ? 'Replace payment QR' : 'Show payment QR'}
                onPress={() => command('payment-requests', { replace: job.settlement.customerState === 'TOKEN_GENERATED' })} />
            </>}
            {state === 'PAYMENT_CONFIRMED' && ready && <>
              <Text selectable>Payment verified · {receipt._id}</Text>
              <Text>Give the goods to the customer before confirming.</Text>
              <Button title="I have handed over this order" onPress={() => command('handover', { confirmed: true })} />
            </>}
          </View>}
          {!busy && !error && ((tab === 'Wallet' && !transfers.length) || (tab === 'History' && !drops.length) ||
            (tab === 'Inbox' && !messages.length)) && <View style={s.card}>
            <Feather name={icons[tab]} size={28} color="#007761" />
            <Text style={s.muted}>{tab === 'History' ? 'Completed deliveries will appear here.' : tab === 'Wallet' ? 'No transactions yet.' : 'Your inbox is up to date.'}</Text>
          </View>}
          {tab === 'Wallet' && transfers.map(t => <View key={t._id} style={s.card}>
            <View style={s.heroRow}><Text style={s.heading}>{purposes[t.purpose] || t.purpose}</Text>
              <Text style={[s.heading, { color: t.direction === 'CREDIT' ? '#007761' : '#ac452a' }]}>
                {t.direction === 'CREDIT' ? '+' : '−'}{inr(t.amount)}</Text></View>
            <Text selectable style={s.muted}>{when(t.createdAt)} · {t._id}</Text>
          </View>)}
          {tab === 'History' && drops.map(d => <View key={d.assignmentId} style={s.card}>
            <Text style={s.heading}>{d.order.orderNo} · {inr(d.order.totals.payable)}</Text><Text>Delivered {when(d.handedOverAt)}</Text>
          </View>)}
          {cursor && <Button title="Older records" onPress={() => run(() => load(tab, cursor))} />}
          {tab === 'Inbox' && <>
            {messages.some(m => !m.isRead) && <Button title="Mark displayed messages read" onPress={() => run(async () => {
              await api.request('/notifications/read', 'PUT', { ids: messages.map(m => m._id) }); await load('Inbox');
            })} />}
            {messages.map(m => <View key={m._id} style={s.card}><Text>{m.text}</Text><Text>{when(m.createdAt)}</Text></View>)}
          </>}
          {tab === 'Profile' && <View style={s.card}>
            <Text>{profile.email} · {profile.phone}</Text>
            <Text>For order issues, contact your dispatch administrator with the order number. Never share your password or enrollment code.</Text>
            <Button title="Sign out" onPress={() => run(async () => { try { await api.logout(); } finally { clearUser(); } })} />
          </View>}
        </>}
        {localDeliveryQA(base) && <Text style={s.qa}>LOCAL QA  ·  TEST FUNDS ONLY</Text>}
      </View>
    </ScrollView>}
    {foreground && loggedIn && <View style={s.nav}>{tabs.map(view => {
      const selected = tab === view;
      const color = selected ? '#007761' : '#586d7a';
      return <Pressable key={view} disabled={busy} accessibilityRole="tab" accessibilityState={{ selected }}
        style={[s.navItem, selected && s.light]} onPress={() => run(() => load(view))}>
        <Feather name={icons[view]} color={color} size={21} />
        <Text style={{ color, fontSize: 12, fontWeight: '600' }}>{view}</Text>
      </Pressable>;
    })}</View>}
  </SafeAreaView></SafeAreaProvider>;
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f0f6f6' },
  page: { padding: 17, gap: 16, paddingBottom: 32 },
  stack: { gap: 14 },
  hero: { backgroundColor: '#0c3040', padding: 20, borderRadius: 24, gap: 14 },
  heroRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 26, fontWeight: '800', color: '#fff' },
  tag: { color: '#8df0c6', fontSize: 11, fontWeight: '800', letterSpacing: 1.1 },
  caption: { color: '#d9eeef', fontSize: 14 },
  amount: { color: '#fff', fontSize: 23, fontWeight: '800' },
  wallet: { flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, borderColor: '#31545f', paddingTop: 14 },
  section: { fontSize: 21, color: '#102e40', fontWeight: '800' },
  refresh: { backgroundColor: '#fff', borderRadius: 22, padding: 13 },
  stage: { alignSelf: 'flex-start', backgroundColor: '#fff3d6', color: '#754611', padding: 9, borderRadius: 10, fontWeight: '700' },
  muted: { color: '#56707b', lineHeight: 20 },
  qa: { fontWeight: '700', letterSpacing: 1.3, fontSize: 11, textAlign: 'center', color: '#526a75' },
  heading: { fontSize: 17, fontWeight: '700', color: '#113448' },
  card: { backgroundColor: '#fff', padding: 19, borderRadius: 20, gap: 14, elevation: 2 },
  nav: { backgroundColor: '#fff', flexDirection: 'row', padding: 8, elevation: 8 },
  navItem: { flex: 1, alignItems: 'center', paddingVertical: 10, gap: 5, borderRadius: 15 },
  button: { backgroundColor: '#007761', borderRadius: 14, padding: 16, alignItems: 'center' },
  label: { fontWeight: '700', color: '#fff' },
  light: { backgroundColor: '#dbf5eb' },
  ink: { color: '#113448' },
  dim: { opacity: 0.45 },
  input: { padding: 12, borderWidth: 1, borderColor: '#9cb1b8', borderRadius: 10, color: '#113448' },
  error: { color: '#a32334', fontWeight: '600' },
  qr: { alignItems: 'center', backgroundColor: '#fff' },
});
