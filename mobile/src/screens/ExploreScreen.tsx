import { useEffect, useState } from 'react';
import { AccessibilityInfo, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { cardColors } from '../../../shared/explore.mjs';
import { Button, Empty, ResourceState, Screen, Txt } from '../components/ui';
import { useResource } from '../hooks/useResource';
import { useRootNavigation } from '../navigation/types';
import { api } from '../services/api';
import type { ExploreCard } from '../services/walletApi';
import { colors, fonts } from '../styles/theme';

function ScooterBanner({ compact }: { compact: boolean }) {
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let current = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', enabled => {
      current = false;
      setReduceMotion(enabled);
    });
    AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (current) setReduceMotion(enabled);
    }).catch(error => console.warn('Could not read reduced motion setting:', error));
    return () => { current = false; subscription.remove(); };
  }, []);
  return <Image source={reduceMotion
    ? require('../../../shared/assets/explore-scooter-still.jpg')
    : require('../../../shared/assets/explore-scooter.gif')}
    style={[s.scooter, compact && s.fullWidth]} resizeMode="contain" />;
}

function Category({ card }: { card: ExploreCard }) {
  const { surface, accent } = cardColors(card.code);
  const [failedImage, setFailedImage] = useState<string>();
  const imageKey = card.imageKey;
  return <View accessible style={[s.card, { backgroundColor: surface, borderColor: accent + '38' }]}>
    {imageKey && failedImage !== imageKey
      ? <Image source={{ uri: `${api.http.baseUrl.replace(/\/$/, '')}/explore/artwork/${imageKey}` }}
          style={s.art} resizeMode="contain" onError={() => setFailedImage(imageKey)} />
      : <Text style={s.icon}>{card.iconKey}</Text>}
    <Txt style={[s.name, { backgroundColor: accent }]}>{card.displayName}</Txt>
    <Txt style={s.details}>{card.description}</Txt>
    <Txt style={[s.status, { color: accent }]}>{!card.active ? 'Coming soon' : card.code === 'order' ? 'Browse products' : 'Update app to open'}</Txt>
  </View>;
}

export function ExploreScreen() {
  const resource = useResource(api.explore);
  const navigation = useRootNavigation();
  const { fontScale, width } = useWindowDimensions();
  const compact = fontScale > 1.3 || width < 340;
  return <Screen backgroundColor={colors.white} contentStyle={s.content} refreshing={resource.loading && !!resource.data} onRefresh={resource.reload}>
    <View style={s.banner}>
      <ScooterBanner compact={compact} />
      {!compact && <Txt style={s.headline}>Products &amp; Services{'\n'}at Your Doorstep</Txt>}
    </View>
    {compact && <Txt style={s.caption}>Products &amp; Services at Your Doorstep</Txt>}
    <ResourceState loading={resource.loading && !resource.data} error={resource.error} onRetry={resource.reload} />
    {resource.data?.categories.length === 0 && <Empty text="No categories available right now." />}
    <View style={s.grid}>
      {resource.data?.categories.map(card => <View key={card.code} style={{ width: compact ? '100%' : '48.5%' }}>
        {card.active && card.code === 'order'
          ? <Pressable accessibilityRole="button" accessibilityLabel={`${card.displayName}, browse products`} style={{ flex: 1 }} onPress={() => navigation.navigate('Order')}><Category card={card} /></Pressable>
          : <Category card={card} />}
      </View>)}
    </View>
    {resource.data?.orderHistoryAvailable && <Button icon="shopping-bag" label="My orders" tone="secondary" onPress={() => navigation.navigate('MyOrders')} />}
    <Button icon="credit-card" label="Back to wallet" tone="secondary" onPress={() => navigation.goBack()} />
  </Screen>;
}

const s = StyleSheet.create({
  content: { width: '100%', maxWidth: 600, alignSelf: 'center', padding: 14, gap: 16 },
  banner: { width: '100%', flexDirection: 'row', alignItems: 'center', overflow: 'hidden', borderRadius: 20, backgroundColor: '#effcff' },
  scooter: { width: '60%', aspectRatio: 380 / 252, borderRadius: 16 },
  fullWidth: { width: '100%' },
  headline: { flex: 1, paddingHorizontal: 6, color: '#092561', fontFamily: fonts.bold, textAlign: 'center', fontSize: 16, lineHeight: 20 },
  caption: { textAlign: 'center', fontFamily: fonts.bold },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12 },
  card: { flex: 1, padding: 10, gap: 5, alignItems: 'center', borderWidth: 1, borderRadius: 20, elevation: 2 },
  art: { width: 58, height: 48 },
  icon: { fontSize: 36, lineHeight: 48 },
  name: { color: colors.white, textAlign: 'center', fontFamily: fonts.bold, fontSize: 13, lineHeight: 18, textTransform: 'uppercase', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 14, overflow: 'hidden' },
  details: { textAlign: 'center', fontSize: 12, lineHeight: 17, color: colors.ink },
  status: { marginTop: 'auto', fontFamily: fonts.semibold, fontSize: 12, lineHeight: 16 },
});
