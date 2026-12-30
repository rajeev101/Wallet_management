import { HttpClient } from './http';
import { localDeliveryQA } from './localDeliveryQA';
import { WalletApi } from './walletApi';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { walletCommand } from '../../../shared/walletCommand.mjs';

const baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL || 'https://www.mapawallet.in/api/v1';
if (!__DEV__ && !baseUrl.startsWith('https://') && !localDeliveryQA(baseUrl)) throw new Error('Production API connections require HTTPS.');
export const api = new WalletApi(new HttpClient(baseUrl));

export async function submitWalletCommand<T extends { success: boolean }>(scope: string, send: (key: string) => Promise<T>) {
  const id = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${baseUrl}:${scope}`);
  return walletCommand({
    get: key => SecureStore.getItemAsync(key),
    set: (key, value) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
    remove: key => SecureStore.deleteItemAsync(key),
    uuid: Crypto.randomUUID,
  }, `wallet-${id}`, send);
}