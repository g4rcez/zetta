/**
 * The web app's one door to the app it runs inside. In a browser there is none and every call here does nothing. In the Zetta phone
 * app (apps/mobile) the page's main frame can ask the native side for a short fixed list of things; the native side checks the frame
 * and the server's address on every call (packages/mobile-shell), so nothing here is a secret or a permission.
 *
 * iOS answers a posted message with a promise; Android posts the answer back with the id it was given.
 */
export const NATIVE_KINDS = ["none", "mobile"] as const;
export type NativeKind = (typeof NATIVE_KINDS)[number];

export type HapticStyle = "light" | "medium" | "selection" | "success" | "warning" | "error";

type IosHandler = { postMessage(message: unknown): Promise<unknown> };
type AndroidBridge = {
  postMessage(message: string): void;
  addEventListener(type: "message", listener: (event: { data: string }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: string }) => void): void;
};
type NativeWindow = {
  webkit?: { messageHandlers?: { zetta?: IosHandler } };
  zettaBridge?: AndroidBridge;
  navigator?: { userAgent?: string };
};

const ANSWER_MS = 5_000;
/** The camera answers when the person has pointed it at a code or closed it. */
const SCAN_MS = 10 * 60_000;
let counter = 0;

const host = (): NativeWindow | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as NativeWindow);

/** The phone app marks its web view's user-agent (`appendUserAgent` in apps/mobile/capacitor.config.ts). */
const inPhoneApp = (page: NativeWindow) =>
  /(^|\s)ZettaMobile\/\d/.test(page.navigator?.userAgent ?? "");

export function nativeKind(page: NativeWindow | undefined = host()): NativeKind {
  if (!page || !inPhoneApp(page)) return "none";
  return page.webkit?.messageHandlers?.zetta || page.zettaBridge ? "mobile" : "none";
}

/** Asks the native side for one thing. Rejects when there is no native side, it refuses, or it does not answer. */
export function callNative<T = unknown>(
  method: string,
  args: Record<string, unknown> = {},
  page: NativeWindow | undefined = host(),
  waitMs = ANSWER_MS,
): Promise<T> {
  if (!page || nativeKind(page) === "none") return Promise.reject(new Error("NO_NATIVE"));
  const ios = page.webkit?.messageHandlers?.zetta;
  if (ios) return ios.postMessage({ method, args }) as Promise<T>;
  const android = page.zettaBridge!;
  return new Promise<T>((resolve, reject) => {
    const id = `${Date.now()}-${++counter}`;
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      android.removeEventListener("message", listener);
      settle();
    };
    const listener = (event: { data: string }) => {
      let answer: { id?: string; result?: T; error?: string };
      try {
        answer = JSON.parse(event.data) as typeof answer;
      } catch {
        return;
      }
      if (answer.id !== id) return;
      finish(() => (answer.error ? reject(new Error(answer.error)) : resolve(answer.result as T)));
    };
    const timer = setTimeout(() => finish(() => reject(new Error("NO_ANSWER"))), waitMs);
    android.addEventListener("message", listener);
    android.postMessage(JSON.stringify({ id, method, args }));
  });
}

/** A call whose answer nobody waits for: in a browser, or when the native side refuses, nothing happens. */
const quiet = (method: string, args?: Record<string, unknown>) =>
  void callNative(method, args).catch(() => undefined);

export const native = {
  /** A short tap of the phone's motor. */
  haptic: (style: HapticStyle = "light") => quiet("haptic", { style }),
  /** Back to the app's list of servers. */
  showServers: () => quiet("showServers"),
  /** Tells the app which colour the page paints, so the status bar and the strip at the bottom match the theme. */
  chrome: (background: string, scheme: "light" | "dark") => quiet("chrome", { background, scheme }),
};

export const SCAN_KINDS = ["qr", "product"] as const;
export type ScanKind = (typeof SCAN_KINDS)[number];
/**
 * Opens the phone's camera for one code and gives its text as it is written there, or null when the person closes the camera. The text is
 * a stranger's: read it with `parseGtin` or `readScanned` (features/scan). Rejects with `UNKNOWN_METHOD` in an app older than this,
 * and with `NO_CAMERA`.
 */
export async function scanCode(
  kind: ScanKind,
  page: NativeWindow | undefined = host(),
): Promise<string | null> {
  const { text } = await callNative<{ text?: unknown }>("scan", { kind }, page, SCAN_MS);
  return typeof text === "string" ? text : null;
}

/** What another app shared to Zetta, as the native side lists it. Files are read one at a time (`shareFile`). */
export type NativeShare = {
  id: string;
  text: string;
  files: { name: string; type: string; size: number }[];
};

const FILE_MS = 30_000;

/** A file as the native side sends it (base64), as bytes. */
function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Takes what another app shared to Zetta and the person sent to this server (they pick the server in the app's launcher). The native
 * side hands it over once and then forgets it. Null in a browser, or when nothing waits. A file that cannot be read is left out.
 */
export async function takeNativeShare(
  page: NativeWindow | undefined = host(),
): Promise<{ text: string; files: File[] } | null> {
  if (!page || nativeKind(page) === "none") return null;
  const answer = await callNative<{ item: NativeShare | null }>("shareTake", {}, page).catch(
    () => null,
  );
  const item = answer?.item;
  if (!item) return null;
  const files: File[] = [];
  for (const [index, file] of item.files.entries()) {
    const read = await callNative<{ data: string }>(
      "shareFile",
      { id: item.id, index },
      page,
      FILE_MS,
    ).catch(() => null);
    if (typeof read?.data !== "string") continue;
    try {
      files.push(new File([bytesOf(read.data)], file.name, { type: file.type }));
    } catch {
      // Not base64: skip the file, keep the rest.
    }
  }
  await callNative("shareDone", { id: item.id }, page).catch(() => undefined);
  return { text: item.text, files };
}

/** `rgb(r, g, b)` or `rgba(...)` as the browser computes it, to `#rrggbb`. Null for anything else (a transparent page, `color(...)`). */
export function rgbToHex(color: string): string | null {
  const parts = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    color.trim(),
  );
  if (!parts) return null;
  if (parts[4] !== undefined && Number.parseFloat(parts[4]) === 0) return null;
  const hex = [parts[1], parts[2], parts[3]].map((part) => {
    const value = Math.min(255, Number(part));
    return value.toString(16).padStart(2, "0");
  });
  return `#${hex.join("")}`;
}
