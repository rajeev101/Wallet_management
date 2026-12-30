import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { enrollmentFromScan } from './session';

type Props = { busy: boolean; onLogin: (email: string, password: string, grant?: string) => void };

export default function PartnerLogin({ busy, onLogin }: Props) {
  const [activate, setActivate] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [grant, setGrant] = useState('');
  const [visible, setVisible] = useState(false);
  const [scan, setScan] = useState(false);
  const [permission, askPermission] = useCameraPermissions();
  const [error, setError] = useState('');
  async function openScanner() {
    setError('');
    try {
      if (!permission?.granted && !(await askPermission()).granted) {
        setError('Allow camera access in Settings or enter your invitation manually.');
        return;
      }
      setScan(true);
    } catch (e) { setError(e instanceof Error ? e.message : 'Camera unavailable.'); }
  }
  function submit() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter your registered email.');
    if (activate && !/^[a-f0-9]{64}$/.test(grant.trim())) return setError('Scan your invitation or enter the full activation code.');
    if (activate && (password.length < 8 || password.length > 16)) return setError('Choose a password of 8 to 16 characters.');
    setError(''); setVisible(false);
    onLogin(email.trim(), password, activate ? grant.trim() : undefined);
    setPassword(''); setGrant('');
  }
  return <View style={s.panel}>
    <View style={s.switch}>
      {['Sign in', 'Activate'].map((label, i) => {
        const active = activate === Boolean(i);
        return <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: active }}
          onPress={() => { setActivate(Boolean(i)); setGrant(''); setPassword(''); setVisible(false); setScan(false); setError(''); }}
          style={[s.tab, active && s.selected]}><Text style={[s.tabLabel, active && s.selectedLabel]}>{label}</Text></Pressable>;
      })}
    </View>
    <Text style={s.title}>{activate ? 'Set up your account' : 'Welcome back'}</Text>
    <Text style={s.copy}>{activate ? 'Use your private invitation and choose a password.' : 'Sign in to manage your pickups and deliveries.'}</Text>
    {activate && <>
      {scan && <CameraView style={s.camera} barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onMountError={e => { setScan(false); setError(e.message); }}
        onBarcodeScanned={({ data }) => {
          setScan(false);
          try {
            const invitation = enrollmentFromScan(data);
            setEmail(invitation.email); setGrant(invitation.grant); setError('');
          } catch (e) { setError(e instanceof Error ? e.message : 'Invalid invitation.'); }
        }} />}
      <Pressable style={s.scan} accessibilityRole="button" onPress={() => scan ? setScan(false) : void openScanner()}>
        <Feather name="maximize" size={19} color="#075a50" />
        <Text style={s.label}>{scan ? 'Close scanner' : 'Scan activation QR'}</Text>
      </Pressable>
    </>}
    <Text style={s.label}>Partner email</Text>
    <View style={s.field}><Feather name="mail" size={18} color="#59717a" />
      <TextInput accessibilityLabel="Partner email" style={s.input} keyboardType="email-address" autoCapitalize="none"
        autoCorrect={false} placeholder="Your registered email" value={email} onChangeText={setEmail} /></View>
    {activate && <>
      <Text style={s.label}>Activation code</Text>
      <View style={s.field}><Feather name="key" size={18} color="#59717a" />
        <TextInput accessibilityLabel="Activation code" style={s.input} secureTextEntry autoCapitalize="none" autoCorrect={false}
          autoComplete="off" placeholder="Scan above or enter code" value={grant} onChangeText={setGrant} /></View>
    </>}
    <Text style={s.label}>{activate ? 'Choose password' : 'Password'}</Text>
    <View style={s.field}><Feather name="lock" size={18} color="#59717a" />
      <TextInput accessibilityLabel="Password" style={s.input} secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false}
        autoComplete={activate ? 'new-password' : 'current-password'} placeholder={activate ? '8 to 16 characters' : 'Enter password'}
        value={password} onChangeText={setPassword} onSubmitEditing={submit} />
      <Pressable accessibilityRole="button" accessibilityLabel={visible ? 'Hide password' : 'Show password'} hitSlop={10}
        onPress={() => setVisible(!visible)}><Feather name={visible ? 'eye-off' : 'eye'} size={20} color="#59717a" /></Pressable>
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    <Pressable accessibilityRole="button" disabled={busy || !password || scan} onPress={submit}
      style={({ pressed }) => [s.primary, (pressed || busy || !password || scan) && s.dim]}>
      <Text style={s.primaryText}>{activate ? 'Activate & sign in' : 'Sign in'}</Text><Feather name="arrow-right" size={20} color="#fff" />
    </Pressable>
    <Text style={s.foot}>{activate ? 'Never share your activation code or password.' : 'First time or resetting your password? Use Activate.'}</Text>
  </View>;
}

const s = StyleSheet.create({
  panel: { padding: 21, borderRadius: 24, backgroundColor: '#fff', elevation: 3 },
  switch: { flexDirection: 'row', padding: 4, backgroundColor: '#eef3f5', borderRadius: 15, marginBottom: 20 },
  tab: { flex: 1, paddingVertical: 12, alignItems: 'center', borderRadius: 12 },
  selected: { backgroundColor: '#fff', elevation: 2 },
  tabLabel: { color: '#60717c', fontWeight: '600' },
  selectedLabel: { color: '#075a50', fontWeight: '800' },
  title: { color: '#102e40', fontSize: 24, fontWeight: '800' },
  copy: { color: '#56707b', marginTop: 5, marginBottom: 18, lineHeight: 20 },
  label: { fontWeight: '700', color: '#163f47', fontSize: 14 },
  field: { flexDirection: 'row', gap: 12, alignItems: 'center', marginTop: 7, marginBottom: 16, borderRadius: 14,
    borderWidth: 1, borderColor: '#d9e5e9', backgroundColor: '#f8fbfc', paddingHorizontal: 14 },
  input: { flex: 1, minHeight: 52, color: '#112e40', fontSize: 16 },
  scan: { marginBottom: 16, padding: 13, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10,
    backgroundColor: '#d9f8ea', borderRadius: 14 },
  camera: { height: 220, marginBottom: 10 },
  primary: { backgroundColor: '#007761', flexDirection: 'row', justifyContent: 'center', gap: 12, alignItems: 'center',
    padding: 16, borderRadius: 15, marginTop: 4 },
  primaryText: { color: 'white', fontSize: 16, fontWeight: '700' },
  dim: { opacity: 0.65 },
  error: { color: '#a32334', marginBottom: 10 },
  foot: { fontSize: 12, textAlign: 'center', marginTop: 15, color: '#59717a' },
});
