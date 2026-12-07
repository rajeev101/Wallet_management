import type { PropsWithChildren } from 'react';
import { Alert, Pressable, View, useWindowDimensions } from 'react-native';
import { CommonActions, DrawerActions, useNavigation, type NavigatorScreenParams } from '@react-navigation/native';
import { createDrawerNavigator, DrawerContentScrollView, DrawerItem, type DrawerContentComponentProps } from '@react-navigation/drawer';
import { Brand, Icon, Notice, Txt, type IconName } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useAction } from '../hooks/useResource';
import { colors, fonts } from '../styles/theme';
import type { RootStack, WalletTabs } from './types';

const Drawer = createDrawerNavigator<{ WalletScreens: NavigatorScreenParams<RootStack> }>();
const walletItems: { screen: keyof WalletTabs; label: string; icon: IconName }[] = [
  { screen: 'Home', label: 'Dashboard', icon: 'home' },
  { screen: 'Scan', label: 'Scan to Pay', icon: 'maximize' },
  { screen: 'Transactions', label: 'Transaction History', icon: 'repeat' },
  { screen: 'Profile', label: 'My Profile', icon: 'user' },
];

export function MenuButton({ light = false }: { light?: boolean }) {
  const navigation = useNavigation();
  return <Pressable accessibilityRole="button" accessibilityLabel="Open navigation menu" onPress={() => navigation.dispatch(DrawerActions.openDrawer())} style={{ width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}><Icon name="menu" size={25} color={light ? colors.white : colors.primaryDark} /></Pressable>;
}

function WalletDrawerContent(props: DrawerContentComponentProps) {
  const auth = useAuth();
  const action = useAction();
  const stack = props.state.routes[0]?.state;
  const active = stack?.routes[stack.index ?? 0];
  const tabState = active?.name === 'Wallet' ? active.state : undefined;
  const activeTab = tabState?.routes[tabState.index ?? 0]?.name;
  const navigate = (screen: 'Wallet' | 'Notifications' | 'AddMoney', tab?: keyof WalletTabs) => {
    props.navigation.closeDrawer();
    if (stack?.key) props.navigation.dispatch({ ...CommonActions.navigate(screen, tab ? { screen: tab } : undefined, { pop: true }), target: stack.key });
    else props.navigation.navigate('WalletScreens', { screen, params: tab ? { screen: tab } : undefined });
  };
  const logout = () => Alert.alert('Sign Out', 'Sign out of MA-PA Wallet?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Sign Out', style: 'destructive', onPress: () => { void action.run(auth.logout); } }]);
  return <DrawerContentScrollView {...props} contentContainerStyle={{ paddingHorizontal: 12 }}>
    <View style={{ paddingVertical: 12, gap: 8 }}><Brand compact /><Txt>{auth.user?.accountType === 'customer' ? 'Customer' : 'Student'}</Txt><Txt numberOfLines={1}>{auth.user?.name}</Txt></View>
    {walletItems.map(item => <DrawerItem key={item.screen} label={item.label} focused={activeTab === item.screen} labelStyle={{ fontFamily: fonts.medium, fontSize: 15 }} activeTintColor={colors.primary} activeBackgroundColor={colors.pale} inactiveTintColor={colors.ink} icon={({ color, size }) => <Icon name={item.icon} color={color} size={size} />} onPress={() => navigate('Wallet', item.screen)} />)}
    <DrawerItem label="Add Money" focused={active?.name === 'AddMoney'} labelStyle={{ fontFamily: fonts.medium, fontSize: 15 }} activeTintColor={colors.primary} activeBackgroundColor={colors.pale} inactiveTintColor={colors.ink} icon={({ color, size }) => <Icon name="plus-circle" color={color} size={size} />} onPress={() => navigate('AddMoney')} />
    <DrawerItem label="Notifications" focused={active?.name === 'Notifications'} labelStyle={{ fontFamily: fonts.medium, fontSize: 15 }} activeTintColor={colors.primary} activeBackgroundColor={colors.pale} inactiveTintColor={colors.ink} icon={({ color, size }) => <Icon name="bell" color={color} size={size} />} onPress={() => navigate('Notifications')} />
    <Notice message={action.error} />
    <DrawerItem label={action.busy ? 'Signing Out...' : 'Logout'} labelStyle={{ fontFamily: fonts.medium, fontSize: 15 }} inactiveTintColor={colors.red} icon={({ color, size }) => <Icon name="log-out" color={color} size={size} />} onPress={() => { if (!action.busy) logout(); }} />
  </DrawerContentScrollView>;
}

export function WalletDrawer({ children }: PropsWithChildren) {
  const { width } = useWindowDimensions();
  return <Drawer.Navigator drawerContent={WalletDrawerContent} screenOptions={{ headerShown: false, drawerType: 'front', drawerStyle: { width: Math.min(320, width * .86), backgroundColor: colors.white }, overlayColor: 'rgba(0, 0, 0, 0.45)' }}><Drawer.Screen name="WalletScreens">{() => children}</Drawer.Screen></Drawer.Navigator>;
}