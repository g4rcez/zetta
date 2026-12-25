/**
 * What a scanned QR code holds, made safe to show. Anyone can print a QR code, so nothing in it runs or opens by itself: a web link is
 * shown with its real site and opened only when the person presses, and everything else is text.
 */
export type LinkWarning = "not_encrypted" | "lookalike" | "ip_address";
/** `credentials`: a user name in the address, which hides the real site. `sign_in`: a Zetta sign-in code, which would sign the phone in as someone. */
export type LinkRefusal = "credentials" | "sign_in";
export type Scanned =
  | { kind: "link"; url: string; host: string; warnings: LinkWarning[] }
  | { kind: "text"; text: string; refused: LinkRefusal | null };

const TEXT_MAX = 4000;
/** Characters that draw nothing, or change how the ones beside them are drawn, except a line break. */
const HIDDEN = /[^\P{C}\n]|[\u2028\u2029]/gu;
const shown = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .slice(0, TEXT_MAX)
    .replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);

/** Whether the address is Zetta's pairing page on any server, however its path is written. */
function isPairing(url: URL): boolean {
  try {
    return /^\/+pair\/*$/i.test(decodeURIComponent(url.pathname));
  } catch {
    return true; // a path that cannot be read is not trusted
  }
}

export function readScanned(raw: string): Scanned {
  const text = raw.trim();
  const asText = (refused: LinkRefusal | null = null): Scanned => ({
    kind: "text",
    text: shown(text),
    refused,
  });
  // `URL` quietly drops line breaks and turns `\` into `/`, so an address with one is not what it looks like.
  if (text.length > TEXT_MAX || !/^https?:\/\/[^\s\\]+$/i.test(text) || shown(text) !== text)
    return asText();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return asText();
  }
  if (url.username || url.password) return asText("credentials");
  if (isPairing(url)) return asText("sign_in");
  const warnings: LinkWarning[] = [];
  if (url.protocol === "http:") warnings.push("not_encrypted");
  if (url.hostname.split(".").some((part) => part.startsWith("xn--"))) warnings.push("lookalike");
  if (/^\d+(\.\d+){3}$/.test(url.hostname) || url.hostname.startsWith("["))
    warnings.push("ip_address");
  return { kind: "link", url: url.href, host: url.host, warnings };
}
