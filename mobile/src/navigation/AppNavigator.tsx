import { useRef } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { DefaultTheme, NavigationContainer, useNavigationContainerRef, type NavigatorScreenParams } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path, Rect } from 'react-native-svg';
import { Brand, BrandImage, Button, Icon, IconButton, Loading, Notice, Screen, Txt, type IconName } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { NotificationProvider, useNotifications } from '../context/NotificationContext';
import { useAction } from '../hooks/useResource';
import { AccessDeniedScreen, ForgotScreen, LoginScreen, RegisterScreen, ResetPasswordScreen, VerifyOTPScreen } from '../screens/AuthScreens';
import { AddMoneyScreen } from '../screens/AddMoneyScreen';
import { AnalyticsScreen, WalletHomeScreen } from '../screens/DashboardScreens';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { ExploreScreen } from '../screens/ExploreScreen';
import { OrderScreen, ProductsScreen, ProductDetailsScreen, CartScreen } from '../screens/OrderScreens';
import { CheckoutScreen, MyOrdersScreen, ReceiptScreen } from '../screens/CheckoutScreens';
import { RewardsScreen } from '../screens/RewardsScreen';
import { ChangePasswordScreen, EditProfileScreen, ProfileScreen } from '../screens/ProfileScreens';
import { ScanPayScreen } from '../screens/ScanPayScreen';
import { TransactionDetailScreen, TransactionsScreen } from '../screens/TransactionsScreens';
import { colors, fonts } from '../styles/theme';
import { useRootNavigation, type RootStack, type WalletTabs } from './types';
import { MenuButton, WalletDrawer } from './WalletDrawer';

const Stack = createNativeStackNavigator<RootStack>();
const WalletTab = createBottomTabNavigator<WalletTabs>();
const headerStyle = { backgroundColor: colors.white };
const headerTitleStyle = { fontFamily: fonts.semibold, fontSize: 17, color: colors.ink };
function BrandedHeaderTitle({ children }: { children: string }) {
  const { width } = useWindowDimensions();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: Math.min(230, Math.max(90, width - 168)) }}><BrandImage width={42} /><Txt numberOfLines={1} style={[headerTitleStyle, { flexShrink: 1 }]}>{children}</Txt></View>;
}
const headerTitle = (props: { children: string }) => <BrandedHeaderTitle {...props} />;

function CustomerQrTabIcon() {
  return <Svg width={29} height={29} viewBox="0 0 28 28"><Path d="M9 3H5a2 2 0 0 0-2 2v4m16-6h4a2 2 0 0 1 2 2v4M25 19v4a2 2 0 0 1-2 2h-4M9 25H5a2 2 0 0 1-2-2v-4" fill="none" stroke={colors.white} strokeWidth={2.7} strokeLinecap="round" /><Rect x={10} y={10} width={3} height={3} rx={.5} fill={colors.white} /><Rect x={16} y={10} width={3} height={3} rx={.5} fill={colors.white} /><Rect x={10} y={16} width={3} height={3} rx={.5} fill={colors.white} /><Rect x={16} y={16} width={3} height={3} rx={.5} fill={colors.white} /></Svg>;
}

function CustomerHomeTabIcon() {
  return <Svg width={25} height={25} viewBox="0 0 24 24"><Path d="M3 10.7 12 3l9 7.7v9.1a1.2 1.2 0 0 1-1.2 1.2h-4.3v-6.4h-7v6.4H4.2A1.2 1.2 0 0 1 3 19.8z" fill={colors.primary} stroke={colors.primary} strokeLinejoin="round" strokeWidth={1.5} /><Path d="M10 21v-5.4h4V21" fill={colors.white} /></Svg>;
}

function HeaderActions() {
  const { unreadCount } = useNotifications();
  const navigation = useRootNavigation();
  return <View style={{ flexDirection: 'row', gap: 2, marginRight: 4 }}><IconButton icon="bell" label="Notifications" badge={unreadCount} onPress={() => navigation.navigate('Notifications')} /><IconButton icon="user" label="Your Profile" onPress={() => navigation.navigate('Wallet', { screen: 'Profile' })} /></View>;
}

function WalletNavigator() {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const customer = user?.accountType === 'customer';
  const icons: Record<keyof WalletTabs, IconName> = { Home: 'home', Scan: 'maximize', Transactions: 'repeat', Rewards: 'gift', Profile: 'user' };
  return <WalletTab.Navigator backBehavior="history" screenOptions={({ route }) => ({ headerStyle, headerTitleStyle, headerLeft: () => <MenuButton />, headerRight: ['Rewards', 'Transactions', 'Profile'].includes(route.name) ? undefined : HeaderActions, tabBarActiveTintColor: colors.primary, tabBarInactiveTintColor: colors.muted, tabBarLabelStyle: { fontFamily: fonts.medium, fontSize: 10 }, tabBarStyle: { height: 72 + insets.bottom, paddingTop: 6, paddingBottom: 5 + insets.bottom, backgroundColor: colors.white, borderTopColor: colors.line, elevation: 8 }, tabBarItemStyle: { paddingVertical: 1 }, tabBarHideOnKeyboard: true, tabBarIcon: ({ color, size, focused }) => route.name === 'Scan' ? <View style={{ width: 62, height: 62, marginTop: 0, borderRadius: 31, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: colors.white }}><CustomerQrTabIcon /></View> : route.name === 'Home' && focused ? <CustomerHomeTabIcon /> : <Icon name={icons[route.name]} color={color} size={size} /> })}>
    <WalletTab.Screen name="Home" component={WalletHomeScreen} options={{ title: `${customer ? 'Customer' : 'Student'} Dashboard`, tabBarLabel: 'Home', headerShown: false }} />
    <WalletTab.Screen name="Rewards" component={RewardsScreen} options={{ title: 'Reward', tabBarLabel: 'Reward', headerTitle }} />
    <WalletTab.Screen name="Scan" component={ScanPayScreen} options={{ title: 'Scan to Pay', tabBarLabel: '', headerTitle }} />
    <WalletTab.Screen name="Transactions" component={TransactionsScreen} options={{ title: 'Transaction History', tabBarLabel: 'History', headerTitle }} />
    <WalletTab.Screen name="Profile" component={ProfileScreen} options={{ headerTitle }} />
  </WalletTab.Navigator>;
}

function Routes() {
  const { user } = useAuth();
  return <Stack.Navigator key={user?._id || 'guest'} screenOptions={{ headerStyle, headerTitleStyle, headerTitle, headerRight: user ? () => <MenuButton /> : undefined, headerTintColor: colors.primary, contentStyle: { backgroundColor: colors.background }, headerBackButtonDisplayMode: 'minimal' }}>
    {!user ? <Stack.Group><Stack.Screen name="Login" component={LoginScreen} options={{ title: 'MA-PA Wallet', headerShown: false }} /><Stack.Screen name="Register" component={RegisterScreen} options={{ title: 'Create Account' }} /><Stack.Screen name="Forgot" component={ForgotScreen} options={{ title: 'Forgot Password' }} /><Stack.Screen name="VerifyOTP" component={VerifyOTPScreen} options={{ title: 'Verify Code' }} /><Stack.Screen name="ResetPassword" component={ResetPasswordScreen} options={{ title: 'Reset Password' }} /></Stack.Group> : <Stack.Group>
      <Stack.Screen name="Wallet" component={WalletNavigator} options={{ headerShown: false }} />
      <Stack.Screen name="AddMoney" component={AddMoneyScreen} options={{ title: 'Add Money Request' }} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="Explore" component={ExploreScreen} options={{ title: 'Explore MA-PA', headerRight: HeaderActions }} />
      <Stack.Screen name="Order" component={OrderScreen} options={{ title: 'Order' }} />
      <Stack.Screen name="OrderProducts" component={ProductsScreen} options={({ route }) => ({ title: route.params.name })} />
      <Stack.Screen name="OrderDetails" component={ProductDetailsScreen} options={{ title: 'Product details' }} />
      <Stack.Screen name="OrderCart" component={CartScreen} options={{ title: 'Shopping cart' }} />
      <Stack.Screen name="Checkout" component={CheckoutScreen} options={{ title: 'Checkout' }} />
      <Stack.Screen name="MyOrders" component={MyOrdersScreen} options={{ title: 'My orders' }} />
      <Stack.Screen name="OrderReceipt" component={ReceiptScreen} options={{ title: 'Order details' }} />
      <Stack.Screen name="TransactionDetail" component={TransactionDetailScreen} options={{ title: 'Transaction Receipt' }} />
      <Stack.Screen name="EditProfile" component={EditProfileScreen} options={{ title: 'Edit Profile' }} />
      <Stack.Screen name="ChangePassword" component={ChangePasswordScreen} options={{ title: 'Change Password' }} />
      <Stack.Screen name="Analytics" component={AnalyticsScreen} options={({ route }) => ({ title: route.params.title })} />
    </Stack.Group>}
    <Stack.Screen name="AccessDenied" component={AccessDeniedScreen} options={{ title: 'Access Denied' }} />
  </Stack.Navigator>;
}

const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, primary: colors.primary, background: colors.background, card: colors.white, text: colors.ink, border: colors.line, notification: colors.red }, fonts: { regular: { fontFamily: fonts.regular, fontWeight: '400' as const }, medium: { fontFamily: fonts.medium, fontWeight: '500' as const }, bold: { fontFamily: fonts.bold, fontWeight: '700' as const }, heavy: { fontFamily: fonts.bold, fontWeight: '700' as const } } };

export function AppNavigator() {
  const auth = useAuth();
  const action = useAction();
  const navigation = useNavigationContainerRef<RootStack & { WalletScreens: NavigatorScreenParams<RootStack> }>();
  const pendingNotification = useRef(false);
  const openNotifications = () => {
    if (!auth.user) return;
    pendingNotification.current = true;
    if (navigation.isReady()) { pendingNotification.current = false; navigation.navigate('WalletScreens', { screen: 'Notifications' }); }
  };
  if (auth.status === 'loading') return <Screen><Brand /><Loading text="Loading your account..." /></Screen>;
  if (auth.status === 'offline') return <Screen><Brand /><Notice message={auth.error} /><Notice message={action.error} /><Button label="Retry Connection" icon="refresh-cw" onPress={auth.restore} /><Button label="Sign Out" tone="secondary" busy={action.busy} onPress={() => action.run(auth.logout)} /></Screen>;
  return <NavigationContainer ref={navigation} onReady={() => { if (pendingNotification.current) openNotifications(); }} theme={theme} linking={{ prefixes: ['campuswallet://'], config: { screens: auth.user ? {} : { Login: 'login', Register: 'register' } } }}>{auth.user ? <NotificationProvider key={auth.user._id} onOpenNotifications={openNotifications}><WalletDrawer><Routes /></WalletDrawer></NotificationProvider> : <Routes />}</NavigationContainer>;
}
