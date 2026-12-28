import { registerPlugin } from "@capacitor/core";

/** Whether the app asks for the phone's face or fingerprint when it opens. */
export const LOCKS = ["off", "biometric"] as const;
export type Lock = (typeof LOCKS)[number];

/** What the phone can check: nothing set up, a face, a fingerprint, or only its passcode. */
export type Biometry = "none" | "face" | "fingerprint" | "passcode";

/** Something another app shared to Zetta: text or a link, and files kept in the app's own folder until they are sent. */
export type SharedItem = {
  id: string;
  text: string;
  files: { name: string; type: string; size: number }[];
};

/**
 * The native side of the app (`ZettaPlugin` in ios/ and android/). Every method checks which page is calling: the launcher may do
 * everything here; a server's page may only do what `apps/web/src/lib/native.ts` lists. A page in an iframe is never answered.
 */
export type ZettaShell = {
  loadServers(): Promise<{ json: string | null }>;
  saveServers(input: { json: string; origins: string[] }): Promise<void>;
  /** A GET with no cookies and no redirects, https only, answer capped at 64 KB: how the launcher asks a server who it is. */
  getJson(input: { url: string }): Promise<{ status: number; body: string }>;
  /** Opens the camera and returns the text of the first QR code, or null when the person closes it. */
  scan(): Promise<{ text: string | null }>;
  getSettings(): Promise<{ lock: Lock; biometry: Biometry }>;
  /** Turning the lock on or off asks for the face, fingerprint or passcode first. `changed` is false when the person cancels. */
  setLock(input: { lock: Lock }): Promise<{ changed: boolean }>;
  /** What another app shared and is still waiting to be sent, if anything. */
  pendingShare(): Promise<{ item: SharedItem | null }>;
  discardShare(): Promise<void>;
  /** Names the server the person sends the waiting share to. Only that server's page may then take it, once. */
  giveShare(input: { origin: string }): Promise<void>;
  /** The page a tapped notification asked for: the launcher opens it when that server is still on the list. */
  takeOpenRequest(): Promise<{ origin: string; path: string } | null>;
  /**
   * What the launcher has painted. The app's own logo, which covers a page that is still blank, goes away, and
   * the strips around the page take its colours. The list follows the phone's light or dark setting; the splash is always dark.
   */
  shown(input: { view: "splash" | "list" }): Promise<void>;
};

export const shell = registerPlugin<ZettaShell>("Zetta");
