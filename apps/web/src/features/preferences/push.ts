import { ApiError, call } from "../chat/chat-client";

/** One device that gets pushes, as the server lists it (never its endpoint or keys). */
export type PushDevice = { id: string; userAgent: string; createdAt: number; lastUsedAt: number };
/** `none`: the server has no key yet. `unavailable`: its key cannot be read (its owner left), so nothing is sent. */
export type PushKeyState = "none" | "set" | "unavailable";
export type PushInfo = { publicKey: string | null; keyState: PushKeyState; devices: PushDevice[] };
export type PushTestResult = { sent: number; failed: number; waited: boolean };

/**
 * What this browser can do. `unsupported`: no Push API here (the phone app's web view, an old browser). `no-worker`: the service worker
 * is not running (a development build, or a page that is not https). `denied`: the person blocked notifications for this site.
 * `off`: it can subscribe. `on`: it is subscribed.
 */
export const PUSH_DEVICE_STATES = ["unsupported", "no-worker", "denied", "off", "on"] as const;
export type PushDeviceState = (typeof PUSH_DEVICE_STATES)[number];

export const pushApi = {
  info: () => call<PushInfo>("/api/push"),
  subscribe: (s: { endpoint: string; p256dh: string; auth: string; userAgent: string }) =>
    call<{ id: string }>("/api/push/subscriptions", "POST", s),
  unsubscribe: (endpoint: string) =>
    call<{ removed: boolean }>("/api/push/subscriptions", "DELETE", { endpoint }),
  remove: (id: string) =>
    call<{ removed: boolean }>(`/api/push/subscriptions/${encodeURIComponent(id)}`, "DELETE"),
  test: (text: { title: string; body: string }) =>
    call<PushTestResult>("/api/push/test", "POST", text),
};

/** The public key as the bytes `pushManager.subscribe` wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const supported = () =>
  typeof window !== "undefined" &&
  typeof Notification !== "undefined" &&
  "PushManager" in window &&
  "serviceWorker" in navigator;

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!supported()) return undefined;
  return (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ?? undefined;
}

/** This browser's state, read again each time (the person can change the site's permission at any moment). */
export async function deviceState(): Promise<PushDeviceState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await registration();
  if (!reg) return "no-worker";
  return (await reg.pushManager.getSubscription().catch(() => null)) ? "on" : "off";
}

/** Asks the browser for permission (call it from a click) and subscribes it with the server's key. */
export async function subscribeThisDevice(publicKey: string): Promise<PushDeviceState> {
  const reg = await registration();
  if (!reg) return supported() ? "no-worker" : "unsupported";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
  const json = sub.toJSON();
  try {
    await pushApi.subscribe({
      endpoint: json.endpoint ?? sub.endpoint,
      p256dh: json.keys?.p256dh ?? "",
      auth: json.keys?.auth ?? "",
      userAgent: navigator.userAgent,
    });
  } catch (e) {
    // The server refused it: leave the browser unsubscribed too, so the two never disagree.
    await sub.unsubscribe().catch(() => false);
    throw e;
  }
  return "on";
}

/** Stops pushes to this browser: on the server first, then in the browser. */
export async function unsubscribeThisDevice(): Promise<PushDeviceState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  if (sub) {
    try {
      await pushApi.unsubscribe(sub.endpoint);
    } catch (e) {
      // A server that no longer knows this device is fine; any other failure leaves the device on and tells the person.
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    await sub.unsubscribe().catch(() => false);
  }
  return deviceState();
}
