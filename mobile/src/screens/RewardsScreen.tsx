import { View } from 'react-native';
import { Heading, Icon, Screen, Txt } from '../components/ui';
import { colors, styles } from '../styles/theme';

export function RewardsScreen() {
  return <Screen backgroundColor={colors.white}><View style={styles.empty}><View style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: colors.pale, alignItems: 'center', justifyContent: 'center' }}><Icon name="gift" size={36} color={colors.primary} /></View><Heading>No rewards available</Heading><Txt style={[styles.muted, { textAlign: 'center' }]}>There are no rewards to display.</Txt></View></Screen>;
}