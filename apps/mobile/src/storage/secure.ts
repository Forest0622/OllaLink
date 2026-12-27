import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const MOBILE_ID_KEY = 'ollalink_mobile_id_v1';

const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

function secretKeyForBridge(bridgeId: string): string {
  // SecureStore keys on iOS/Android allow alphanumeric, '.', '-', '_'
  const safeId = bridgeId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `ollalink_secret_${safeId}`;
}

export function getRandomBytes(length: number): Uint8Array {
  return Crypto.getRandomBytes(length);
}

export function getRandomHex(byteLength: number): string {
  const bytes = Crypto.getRandomBytes(byteLength);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export async function getOrCreateMobileId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(MOBILE_ID_KEY, SECURE_OPTIONS);
  if (existing) {
    return existing;
  }
  const created = `mob-${Crypto.randomUUID()}`;
  await SecureStore.setItemAsync(MOBILE_ID_KEY, created, SECURE_OPTIONS);
  return created;
}

export async function saveBridgeSecret(bridgeId: string, deviceSecretHex: string): Promise<void> {
  await SecureStore.setItemAsync(secretKeyForBridge(bridgeId), deviceSecretHex, SECURE_OPTIONS);
}

export async function getBridgeSecret(bridgeId: string): Promise<string | null> {
  return SecureStore.getItemAsync(secretKeyForBridge(bridgeId), SECURE_OPTIONS);
}

export async function deleteBridgeSecret(bridgeId: string): Promise<void> {
  await SecureStore.deleteItemAsync(secretKeyForBridge(bridgeId), SECURE_OPTIONS);
}
