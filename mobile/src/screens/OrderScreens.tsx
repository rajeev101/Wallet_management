import { useState } from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Empty, Heading, Icon, IconButton, Notice, ResourceState, Screen, Txt } from '../components/ui';
import { useAction, useResource } from '../hooks/useResource';
import { useRootNavigation, type StackProps } from '../navigation/types';
import { api } from '../services/api';
import type { Pack, Product, ShoppingCart } from '../services/walletApi';
import { colors, fonts, styles } from '../styles/theme';
import { money } from '../utils/wallet';

function packLabel({ packSize, unit }: Pack) {
  if (packSize >= 1000 && (unit === 'g' || unit === 'ml')) return `${packSize / 1000} ${unit === 'g' ? 'kg' : 'L'}`;
  return `${packSize} ${unit}${packSize > 1 && (unit === 'piece' || unit === 'packet') ? 's' : ''}`;
}

function Photo({ imageKey, alt, large = false }: { imageKey?: string | null; alt: string; large?: boolean }) {
  const [failed, setFailed] = useState<string>();
  const size = large ? s.large : s.thumb;
  return imageKey && imageKey !== failed
    ? <Image accessibilityLabel={alt} source={{ uri: `${api.http.baseUrl.replace(/\/$/, '')}/explore/artwork/${imageKey}` }}
        style={size} resizeMode="contain" onError={() => setFailed(imageKey)} />
    : <View style={[size, s.fallback]}><Icon name="shopping-bag" size={30} /></View>;
}

function useCart() {
  const resource = useResource(api.cart);
  const action = useAction();
  const cart = resource.data;
  const change = (request: (version: number) => Promise<ShoppingCart>) => action.run(async () => {
    if (!cart || resource.loading || resource.error) return;
    try { await request(cart.version); }
    finally { await resource.reload(); }
  });
  return {
    cart, error: resource.error || action.error, reload: () => { action.setError(''); return resource.reload(); },
    busy: !cart || action.busy || resource.loading || Boolean(resource.error),
    set: (pack: Pack, quantity: number) => change(version => api.setCartItem(pack, quantity, version)),
    remove: (id: string) => change(version => api.removeCartItem(id, version)),
    clear: () => change(api.clearCart),
  };
}
type CartControls = ReturnType<typeof useCart>;

function CartLink({ state }: { state: CartControls }) {
  const navigation = useRootNavigation();
  const count = state.cart?.items.reduce((sum, item) => sum + item.quantity, 0);
  return <View style={{ gap: 6 }}>
    <Button icon="shopping-cart" label={count ? `View cart (${count})` : 'View cart'} onPress={() => navigation.navigate('OrderCart')} />
    <Notice message={state.error} />
  </View>;
}

function Stepper({ pack, state }: { pack: Pack; state: CartControls }) {
  const item = state.cart?.items.find(line => line.variantId === pack._id);
  const quantity = item?.quantity ?? 0;
  if (item?.priceChanged || item?.unavailable || (item && item.pack?.priceVersion !== pack.priceVersion)) {
    return <Txt style={{ color: colors.amber }}>Review in cart</Txt>;
  }
  if (!pack.available) return <Txt style={{ color: colors.red }}>Out of stock</Txt>;
  if (!quantity) return <Button label="Add" icon="plus" tone="secondary" disabled={state.busy} onPress={() => state.set(pack, 1)} />;
  return <View style={s.stepper}>
    <IconButton label={`Decrease ${packLabel(pack)}`} icon="minus" disabled={state.busy}
      onPress={() => quantity === 1 ? state.remove(pack._id) : state.set(pack, quantity - 1)} />
    <Txt style={styles.strong}>{quantity}</Txt>
    <IconButton label={`Increase ${packLabel(pack)}`} icon="plus" disabled={state.busy || quantity >= pack.available}
      onPress={() => state.set(pack, quantity + 1)} />
  </View>;
}

export function OrderScreen({ navigation }: StackProps<'Order'>) {
  const categories = useResource(api.orderCategories);
  const state = useCart();
  return <Screen refreshing={categories.loading} onRefresh={() => { void categories.reload(); void state.reload(); }}>
    <CartLink state={state} />
    <Button label="My orders" icon="shopping-bag" tone="secondary" onPress={() => navigation.navigate('MyOrders')} />
    <Heading>Shop by category</Heading>
    <ResourceState loading={categories.loading} error={categories.error} onRetry={categories.reload} />
    {!categories.error && categories.data?.categories.map(category =>
      <Pressable key={category.code} accessibilityRole="button" style={[styles.panel, styles.between]}
        onPress={() => navigation.navigate('OrderProducts', { category: category.code, name: category.name })}>
        <Photo imageKey={category.imageKey} alt={category.name} />
        <View style={styles.fill}><Heading>{category.name}</Heading>
          {!!category.description && <Txt style={styles.muted}>{category.description}</Txt>}</View>
        <Icon name="chevron-right" />
      </Pressable>)}
    {!categories.error && categories.data?.categories.length === 0 && <Empty text="No categories available yet." />}
  </Screen>;
}

function ProductRow({ product, state }: { product: Product; state: CartControls }) {
  const navigation = useRootNavigation();
  const pack = product.variants.find(v => v.available) ?? product.variants[0];
  return <View style={styles.panel}>
    <Pressable accessibilityRole="button" style={styles.between} onPress={() => navigation.navigate('OrderDetails', { code: product.code })}>
      <Photo imageKey={product.images[0]?.imageKey} alt={product.name} />
      <View style={styles.fill}><Heading>{product.name}</Heading>
        <Txt style={styles.muted}>{product.variants.length > 1 ? `${product.variants.length} pack sizes` : 'View details'}</Txt>
      </View><Icon name="chevron-right" />
    </Pressable>
    {pack ? <View style={[styles.row, s.spread]}>
      <Txt style={styles.strong}>{packLabel(pack)} · {money(pack.price)}</Txt>
      <Stepper pack={pack} state={state} />
    </View> : <Txt>Unavailable</Txt>}
  </View>;
}

export function ProductsScreen({ route }: StackProps<'OrderProducts'>) {
  const { category } = route.params;
  const state = useCart();
  const [cursor, setCursor] = useState<string>();
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const page = useResource(() => api.orderProducts(category, cursor), [category, cursor]);
  return <Screen key={cursor ?? 'first'} refreshing={page.loading} onRefresh={() => { void page.reload(); void state.reload(); }}>
    <CartLink state={state} />
    <ResourceState loading={page.loading} error={page.error} onRetry={page.reload} />
    {!page.loading && !page.error && page.data && <>
      {page.data.products.map(product => <ProductRow key={product.code} product={product} state={state} />)}
      {!page.data.products.length && <Empty text="No products available here yet." />}
      {page.data.next && <Button label="Next products" onPress={() => {
        setPrevious([...previous, cursor]); setCursor(page.data?.next ?? undefined);
      }} />}
    </>}
    {!!previous.length && <Button tone="secondary" label="Previous products" onPress={() => {
      setCursor(previous[previous.length - 1]); setPrevious(previous.slice(0, -1));
    }} />}
  </Screen>;
}

export function ProductDetailsScreen({ route }: StackProps<'OrderDetails'>) {
  const detail = useResource(() => api.orderProduct(route.params.code), [route.params.code]);
  const product = detail.data?.product;
  const state = useCart();
  const [selected, setSelected] = useState<string>();
  const image = product?.images.find(i => i.imageKey === selected) ?? product?.images[0];
  return <Screen refreshing={detail.loading} onRefresh={() => { void detail.reload(); void state.reload(); }}>
    <CartLink state={state} />
    <ResourceState loading={detail.loading} error={detail.error} onRetry={detail.reload} />
    {product && !detail.error && <>
      <Photo large imageKey={image?.imageKey} alt={image?.alt || product.name} />
      {product.images.length > 1 && <ScrollView horizontal contentContainerStyle={{ gap: 10 }}>
        {product.images.map((photo, index) => <Pressable key={photo.imageKey} accessibilityRole="button"
          accessibilityLabel={`View image ${index + 1}`} accessibilityState={{ selected: photo.imageKey === image?.imageKey }}
          onPress={() => setSelected(photo.imageKey)}>
          <Photo imageKey={photo.imageKey} alt={photo.alt} />
        </Pressable>)}
      </ScrollView>}
      <Txt style={styles.title}>{product.name}</Txt>
      {!!product.description && <Txt>{product.description}</Txt>}
      <Heading>Choose a pack</Heading>
      {product.variants.map(pack => <View key={pack._id} style={[styles.panel, styles.row, s.spread]}>
        <View><Txt style={styles.strong}>{packLabel(pack)}</Txt><Txt style={s.price}>{money(pack.price)}</Txt></View>
        <Stepper pack={pack} state={state} />
      </View>)}
      {!product.variants.length && <Empty text="No packs available." />}
    </>}
  </Screen>;
}

export function CartScreen() {
  const state = useCart();
  const { cart } = state;
  const navigation = useRootNavigation();
  return <Screen refreshing={state.busy && !!cart && !state.error} onRefresh={state.reload}>
    <ResourceState loading={!cart && !state.error} error={state.error} onRetry={state.reload} />
    {cart && (!cart.items.length ? <>
      <Empty text="Your cart is empty." />
      <Button label="Browse categories" onPress={() => navigation.popTo('Order')} />
    </> : <>
      {cart.items.map(({ variantId, pack, quantity, priceChanged, seenPrice, unavailable, total }) =>
        <View key={variantId} style={styles.panel}>
          <View style={styles.between}>
            <Photo imageKey={pack?.imageKey} alt={pack?.name || 'Unavailable'} />
            <View style={styles.fill}>
              <Heading>{pack?.name || 'Unavailable product'}</Heading>
              {pack && <Txt>{packLabel(pack)} · {money(pack.price)} each</Txt>}
              <Txt>Quantity: {quantity}</Txt>
            </View>
            <IconButton label={`Remove ${pack?.name || 'item'}`} icon="trash-2" disabled={state.busy} onPress={() => state.remove(variantId)} />
          </View>
          {priceChanged && pack && <Txt style={{ color: colors.amber }}>Price changed from {money(seenPrice)} to {money(pack.price)}.</Txt>}
          {unavailable && <Txt style={{ color: colors.red }}>{pack?.available ? `Only ${pack.available} available.` : 'Unavailable.'} Excluded from subtotal.</Txt>}
          {pack && (priceChanged || unavailable) && pack.available > 0 &&
            <Button label={`Accept ${Math.min(quantity, pack.available)} at ${money(pack.price)} each`} disabled={state.busy}
              onPress={() => state.set(pack, Math.min(quantity, pack.available))} />}
          {pack && !unavailable && <View style={[styles.row, s.spread]}>
            {!priceChanged && <Stepper pack={pack} state={state} />}
            <Txt style={s.price}>{total === null ? 'Amount too large' : money(total)}</Txt>
          </View>}
        </View>)}
      <View style={styles.panel}>
        <Heading>Subtotal · {cart.subtotal === null ? 'Amount too large' : money(cart.subtotal)}</Heading>
        <Txt style={styles.muted}>Your wallet must cover the total. Placing an order will not deduct money or reserve stock.</Txt>
        {cart.items.some(item => item.unavailable || item.priceChanged) &&
          <Txt style={{ color: colors.amber }}>Resolve unavailable packs and price changes before checkout.</Txt>}
        <Button label="Proceed to checkout" icon="credit-card"
          disabled={state.busy || !cart.subtotal || cart.items.some(item => item.unavailable || item.priceChanged)}
          onPress={() => navigation.navigate('Checkout', { cartVersion: cart.version })} />
      </View>
      <Button label="Continue shopping" onPress={() => navigation.goBack()} />
      <Button tone="danger" label="Clear cart" disabled={state.busy} onPress={() => Alert.alert('Clear cart?', 'Remove all packs from your cart?', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Clear', style: 'destructive', onPress: () => { void state.clear(); } },
      ])} />
    </>)}
  </Screen>;
}

const s = StyleSheet.create({
  thumb: { width: 68, height: 68, borderRadius: 12, backgroundColor: colors.white },
  large: { width: '100%', aspectRatio: 1.5, borderRadius: 18, backgroundColor: colors.white },
  fallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.pale },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: 14, backgroundColor: colors.pale },
  spread: { justifyContent: 'space-between' },
  price: { fontFamily: fonts.bold, fontSize: 17, color: colors.primary },
});
