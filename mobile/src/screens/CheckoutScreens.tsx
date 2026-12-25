import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { usePreventRemove } from '@react-navigation/native';
import { Button, Detail, Empty, Field, Heading, Notice, ResourceState, Screen, Txt } from '../components/ui';
import { useAction, useResource } from '../hooks/useResource';
import type { StackProps } from '../navigation/types';
import { api } from '../services/api';
import { ApiError } from '../services/http';
import type { Address, AddressFields, OrderReview, OrderSummary, OrderReceipt } from '../services/walletApi';
import { colors, styles } from '../styles/theme';
import { dateTime, money } from '../utils/wallet';

const fields = [
  ['recipientName', 'Recipient name'], ['mobile', 'Mobile number'], ['house', 'House / flat'],
  ['streetArea', 'Street and area'], ['landmark', 'Landmark (optional)'], ['city', 'City'],
  ['state', 'State'], ['pincode', 'Pincode'],
] as const;

function Delivery({ address }: { address: AddressFields }) {
  return <View>
    <Txt style={styles.strong}>{address.recipientName} · {address.type}</Txt>
    <Txt>{[address.house, address.streetArea, address.landmark, address.city, address.state, address.pincode].filter(Boolean).join(', ')}</Txt>
    <Txt>{address.mobile}</Txt>
  </View>;
}

function AddressEditor({ existing, done }: { existing?: Address; done: () => void }) {
  const action = useAction();
  const [draft, setDraft] = useState<AddressFields>({
    recipientName: existing?.recipientName ?? '', mobile: existing?.mobile ?? '', house: existing?.house ?? '',
    streetArea: existing?.streetArea ?? '', city: existing?.city ?? '', state: existing?.state ?? '',
    landmark: existing?.landmark ?? '', pincode: existing?.pincode ?? '', type: existing?.type ?? 'HOME',
  });
  return <View style={styles.section}>
    <Heading>{existing ? 'Edit address' : 'New address'}</Heading>
    {fields.map(([key, label]) => <Field key={key} label={label} value={draft[key]} editable={!action.busy}
      maxLength={key === 'mobile' ? 10 : key === 'pincode' ? 6 : 150}
      keyboardType={key === 'mobile' || key === 'pincode' ? 'number-pad' : 'default'}
      onChangeText={value => setDraft({ ...draft, [key]: value })} />)}
    <View style={styles.row}>{(['HOME', 'OFFICE', 'OTHER'] as const).map(type =>
      <Button key={type} label={type} tone={draft.type === type ? 'primary' : 'secondary'} onPress={() => setDraft({ ...draft, type })} />)}</View>
    <Notice message={action.error} />
    <Button label="Save address" busy={action.busy} onPress={() => action.run(async () => {
      if (fields.some(([key]) => key !== 'landmark' && !draft[key]?.trim())) throw new Error('Complete all required address fields.');
      if (!/^[6-9]\d{9}$/.test(draft.mobile) || !/^\d{6}$/.test(draft.pincode)) throw new Error('Enter a valid 10-digit mobile number and 6-digit pincode.');
      await api.saveAddress(draft, existing);
      done();
    })} />
    <Button label="Cancel" disabled={action.busy} tone="secondary" onPress={done} />
  </View>;
}

function Summary({ data }: { data: OrderReview['quote'] | OrderReceipt }) {
  return <>
    <View style={styles.panel}><Heading>Deliver to</Heading><Delivery address={data.delivery} /></View>
    <View style={styles.panel}>
      {data.items.map(item => <View key={item.variantId}>
        <Txt style={styles.strong}>{item.productName} · {item.packSize} {item.unit}</Txt>
        <Txt>{item.quantity} × {money(item.unitPrice)} = {money(item.lineTotal)}</Txt>
      </View>)}
      <View style={styles.divider} />
      <Detail label="Subtotal" value={money(data.totals.subtotal)} />
      <Detail label="Delivery" value={data.totals.deliveryCharge ? money(data.totals.deliveryCharge) : 'Free'} />
      <Detail label="Total" value={money(data.totals.payable)} />
    </View>
  </>;
}

export function CheckoutScreen({ navigation, route }: StackProps<'Checkout'>) {
  const addresses = useResource(api.addresses);
  const action = useAction();
  const [editor, setEditor] = useState<{ existing?: Address }>();
  const [review, setReview] = useState<OrderReview>();
  const [uncertain, setUncertain] = useState(false);
  const [placedOrder, setPlacedOrder] = useState<string>();
  usePreventRemove(action.busy, () => {});
  useEffect(() => {
    if (placedOrder && !action.busy) navigation.replace('OrderReceipt', { orderNo: placedOrder, placed: true });
  }, [navigation, placedOrder, action.busy]);
  const finishEditing = () => { setEditor(undefined); action.setError(''); void addresses.reload(); };
  if (editor) return <Screen><AddressEditor existing={editor.existing} done={finishEditing} /></Screen>;
  if (!review) return <Screen refreshing={addresses.loading} onRefresh={addresses.reload}>
    <Heading>Choose a delivery address</Heading>
    <ResourceState loading={addresses.loading} error={addresses.error} onRetry={addresses.reload} />
    <Notice message={action.error} />
    {addresses.data?.addresses.map(address => <View style={styles.panel} key={address._id}>
      <Delivery address={address} />
      <Button label="Review order here" disabled={action.busy} onPress={() => action.run(async () => {
        setReview(await api.reviewOrder(route.params.cartVersion, address));
      })} />
      <View style={styles.row}>
        <Button label="Edit" tone="secondary" disabled={action.busy} onPress={() => setEditor({ existing: address })} />
        <Button label="Remove" tone="danger" disabled={action.busy} onPress={() => Alert.alert('Remove address?', 'Past orders will keep their delivery details.', [
          { text: 'Cancel' }, { text: 'Remove', style: 'destructive', onPress: () => { void action.run(async () => {
            await api.removeAddress(address); await addresses.reload();
          }); } },
        ])} />
      </View>
    </View>)}
    <Button label="Add delivery address" icon="plus" disabled={action.busy} onPress={() => setEditor({})} />
  </Screen>;
  const { quote, balance, merchant } = review;
  const shortfall = quote.totals.payable - balance;
  const place = () => action.run(async () => {
    try {
      const result = await api.placeOrder(quote._id);
      setPlacedOrder(result.orderNo);
    } catch (error) {
      setUncertain(!(error instanceof ApiError) || !error.status || error.status >= 500);
      throw error;
    }
  });
  return <Screen>
    <Heading>Review order · {merchant}</Heading>
    <Summary data={quote} />
    <Detail label="MA-PA Wallet balance" value={money(balance)} />
    <Txt>We check your balance only. No money will be deducted and no stock will be reserved.</Txt>
    <Txt style={styles.muted}>Review valid until {dateTime(quote.expiresAt)}.</Txt>
    {shortfall > 0 && <Txt style={{ color: colors.red }}>Insufficient balance. Add {money(shortfall)} to your wallet before ordering.</Txt>}
    <Notice message={action.error} />
    {uncertain && <Txt>Order not confirmed. Check My orders or retry this same checkout.</Txt>}
    <Button label={uncertain ? 'Retry same checkout' : 'Place order'} busy={action.busy}
      disabled={shortfall > 0 || !!placedOrder} onPress={() => { void place(); }} />
    {uncertain ? <Button label="My orders" tone="secondary" onPress={() => navigation.navigate('MyOrders')} /> :
      <Button label="Choose address again" disabled={action.busy} tone="secondary" onPress={() => { setReview(undefined); action.setError(''); }} />}
  </Screen>;
}

export function MyOrdersScreen({ navigation }: StackProps<'MyOrders'>) {
  const [before, setBefore] = useState<string>();
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const resource = useResource(() => api.orders(before), [before]);
  const rows: OrderSummary[] = resource.data?.orders ?? [];
  return <Screen key={before || 'latest'} refreshing={resource.loading} onRefresh={resource.reload}>
    <ResourceState loading={resource.loading} error={resource.error} onRetry={resource.reload} />
    {!resource.loading && !resource.error && <>
      {!rows.length && <Empty text="No orders yet." />}
      {rows.map(item => <View key={item._id} style={styles.panel}>
        <Heading>{item.status} · {money(item.totals.payable)}</Heading>
        <Txt selectable>Order ID: {item.orderNo}</Txt>
        <Txt>{item.paymentStatus} · {dateTime(item.createdAt)}</Txt>
        <Button label="View order details" tone="secondary" onPress={() => navigation.navigate('OrderReceipt', { orderNo: item.orderNo })} />
      </View>)}
      {resource.data?.more && <Button label="Older orders" onPress={() => { setPrevious([...previous, before]); setBefore(rows.at(-1)?._id); }} />}
    </>}
    {!!previous.length && <Button label="Newer orders" onPress={() => { setBefore(previous.at(-1)); setPrevious(previous.slice(0, -1)); }} />}
  </Screen>;
}

export function ReceiptScreen({ route, navigation }: StackProps<'OrderReceipt'>) {
  const { orderNo, placed } = route.params;
  const resource = useResource(() => api.orderReceipt(orderNo), [orderNo]);
  const order = resource.data?.order;
  return <Screen refreshing={resource.loading} onRefresh={resource.reload}>
    {placed && <Heading>Order placed successfully</Heading>}
    <Txt selectable style={styles.strong}>Order ID: {orderNo}</Txt>
    {placed && <Txt>No money was deducted from your wallet.</Txt>}
    <ResourceState loading={resource.loading} error={resource.error} onRetry={resource.reload} />
    {order && <>
      <View style={styles.panel}>
        <Heading>{order.paymentStatus === 'PAID' ? 'Paid with MA-PA Wallet' : 'Unpaid'}</Heading>
        {order.paymentId && <Txt selectable>Transaction: {order.paymentId}</Txt>}
        {order.history.map(event => <Txt key={event.status}>{event.status} · {dateTime(event.at)}</Txt>)}
      </View>
      <Summary data={order} />
    </>}
    {placed && <Button label="Back to wallet" onPress={() => navigation.popToTop()} />}
  </Screen>;
}
