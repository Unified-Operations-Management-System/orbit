import type { components } from "@orbit/api-client";
import { api } from "@/lib/api";

type Member = components["schemas"]["Member"];

/** Every badge QR is this prefix plus the badge code. */
export const BADGE_PAYLOAD_PREFIX = "orbit-badge:";

/** A badge the tablet saw: a scanned QR code or a tapped NFC tag's UID. */
export type BadgeScan = { method: "badge_qr"; badgeCode: string } | { method: "badge_nfc"; nfcUid: string };

export type KioskSession = { token: string; expiresAt: Date; member: Member };

export type KioskDeviceInfo = { id: string; name: string };

/** Resolves the tablet a token belongs to, or null when it is unknown or revoked. */
export async function kioskDevice(deviceToken: string): Promise<KioskDeviceInfo | null> {
  const { data, error } = await api.GET("/kiosk/device", { params: { header: { "X-Orbit-Kiosk": deviceToken } } });
  if (error || !data) return null;
  return { id: data.id, name: data.name };
}

/** Returns the session, or null when the badge or PIN was rejected (401/422). */
export async function kioskSignIn(deviceToken: string, badge: BadgeScan, pin: string): Promise<KioskSession | null> {  const { data, error } = await api.POST("/auth/sign-in", {
    headers: { "X-Orbit-Kiosk": deviceToken },
    body: { ...badge, pin },
  });
  if (error || !data) return null; // every rejection looks the same; never say which failed
  return { token: data.token, expiresAt: new Date(data.expiresAt), member: data.member };
}

/** Revokes the session server-side. Failures don't matter: the token is dropped locally regardless. */
export async function kioskSignOut(token: string): Promise<void> {
  await api.POST("/auth/sign-out", { headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
}

/** Returns the badge code, or null for QR payloads that aren't Orbit badges. */
export function parseBadgePayload(qr: string): string | null {
  return qr.startsWith(BADGE_PAYLOAD_PREFIX) ? qr.slice(BADGE_PAYLOAD_PREFIX.length) : null;
}
