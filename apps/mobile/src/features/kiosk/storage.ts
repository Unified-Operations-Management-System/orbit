import * as SecureStore from "expo-secure-store";

// The kiosk device token identifies the tablet to the API. It lives in the
// device keychain so a wiped app keeps its registration, unlike session tokens,
// which never touch storage at all.
const TOKEN_KEY = "orbit.kiosk.deviceToken";
const NAME_KEY = "orbit.kiosk.deviceName";

export type KioskDevice = { token: string; name: string };

export async function loadDevice(): Promise<KioskDevice | null> {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (!token) return null;
  const name = (await SecureStore.getItemAsync(NAME_KEY)) ?? "Kiosk tablet";
  return { token, name };
}

export async function saveDevice(token: string, name: string): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, token);
  await SecureStore.setItemAsync(NAME_KEY, name);
}

export async function clearDevice(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await SecureStore.deleteItemAsync(NAME_KEY);
}

/** "dev-kiosk-line-1" → "Line 1 tablet"; a real token is a secret, so it never becomes the name. */
export function defaultDeviceName(token: string): string {
  if (!token.startsWith("dev-kiosk-")) return "Kiosk tablet";
  const rest = token.replace(/^dev-kiosk-/, "").replace(/-/g, " ").trim();
  const named = rest ? rest[0].toUpperCase() + rest.slice(1) : "Kiosk";
  return `${named} tablet`;
}
