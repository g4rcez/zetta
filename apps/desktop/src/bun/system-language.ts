import { resolveLanguage, type Language } from "@zetta/core/language";

/** The tags in what `defaults read -g AppleLanguages` prints: `(\n    "pt-BR",\n    "en-US"\n)`. */
export const appleLanguages = (output: string): string[] =>
  output.match(/[A-Za-z]{2,3}(-[A-Za-z0-9]+)*/g) ?? [];

const read = () =>
  Bun.spawnSync(["/usr/bin/defaults", "read", "-g", "AppleLanguages"]).stdout.toString();

/**
 * The language of the main process (tray, menus, the sign-in page). An app opened from Finder has no `LANG`, so on macOS the system's own
 * list is asked. `ZETTA_DESKTOP_LANGUAGE` overrides it (tests).
 */
export function systemLanguage(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  apple: () => string = read,
): Language {
  const tags = [env.ZETTA_DESKTOP_LANGUAGE];
  try {
    if (platform === "darwin") tags.push(...appleLanguages(apple()));
  } catch {
    // `defaults` could not run: the locale below still answers.
  }
  tags.push(env.LC_ALL || env.LC_MESSAGES || env.LANG);
  tags.push(Intl.DateTimeFormat().resolvedOptions().locale);
  return resolveLanguage(
    null,
    tags.filter((tag): tag is string => Boolean(tag)),
  );
}
