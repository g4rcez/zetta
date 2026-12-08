import { describeUserAgent } from "@zetta/core/user-agent";
import { t } from "@/i18n";

/** "Firefox on macOS": a label a person recognises, from the browser and system a device was read as. */
export function labelDevice({ browser, os }: { browser?: string | null; os?: string | null }) {
  if (browser && os) return t("preferences:sessions.browserOnSystem", { browser, system: os });
  return browser ?? os ?? t("preferences:sessions.unknownDevice");
}

/** The same label, from the browser's user-agent text. */
export function describeDevice(userAgent: string | null) {
  return labelDevice(describeUserAgent(userAgent));
}
