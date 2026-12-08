/**
 * What a browser's user-agent text says about the device it runs on. Shared by the web app (which words it for the person) and the
 * server (which stores nothing from it: it parses on read, so a better parser fixes old sessions too). No dependency on purpose: the
 * list is short, and a wrong guess only changes a label.
 */

export const DEVICE_FORMS = ["phone", "tablet", "computer", "unknown"] as const;
export type DeviceForm = (typeof DEVICE_FORMS)[number];

export type UserAgentInfo = {
  /** `Edge`, `Opera`, `Firefox`, `Chrome` or `Safari`; undefined when the text names none of them. */
  browser: string | undefined;
  /** `iOS`, `Android`, `Windows`, `macOS`, `ChromeOS` or `Linux`; undefined when the text names none of them. */
  os: string | undefined;
  /** Phone, tablet or computer, from the system and the `Mobile` hint; `unknown` when the system is not named. */
  form: DeviceForm;
};

// Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

// Order matters: an iPhone's text also says "Mac OS X", and Android's also says "Linux".
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

function formOf(ua: string, os: string | undefined): DeviceForm {
  if (!os) return "unknown";
  if (/iPad/.test(ua)) return "tablet";
  if (/iPhone|iPod/.test(ua)) return "phone";
  // Android phones say `Mobile`; Android tablets do not.
  if (os === "Android") return /Mobile/.test(ua) ? "phone" : "tablet";
  return "computer";
}

export function describeUserAgent(userAgent: string | null | undefined): UserAgentInfo {
  const ua = userAgent ?? "";
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const os = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  return { browser, os, form: formOf(ua, os) };
}
