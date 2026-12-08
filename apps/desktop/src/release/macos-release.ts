/** Pure helpers of the macOS release script (`scripts/build-macos.ts`), kept apart so they can be tested without a Mac or a keychain. */

/**
 * `KEY=VALUE` lines (an optional `export`, quotes around the value, `#` comments, blank lines). Used for the local file that holds the
 * names of the signing identity and the notary key, never a secret itself.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!.trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[m[1]!] = value;
  }
  return out;
}

/** The `Developer ID Application` identities in the output of `security find-identity -v -p codesigning`. */
export function developerIds(output: string): string[] {
  const found = new Set<string>();
  for (const line of output.split("\n")) {
    const m = /"(Developer ID Application: [^"]+)"/.exec(line);
    if (m) found.add(m[1]!);
  }
  return [...found];
}

/** A leading `~/` in a value is the home folder (the tools that read these values do not expand it). */
export function expandHome(value: string, home: string): string {
  return value === "~" ? home : value.startsWith("~/") ? `${home}${value.slice(1)}` : value;
}

export type NotaryKey = { issuer: string; keyId: string; keyPath: string };

/** The App Store Connect API key named in the environment, when all three parts are there. */
export function notaryKey(env: Record<string, string | undefined>): NotaryKey | undefined {
  const issuer = env.ELECTROBUN_APPLEAPIISSUER;
  const keyId = env.ELECTROBUN_APPLEAPIKEY;
  const keyPath = env.ELECTROBUN_APPLEAPIKEYPATH;
  return issuer && keyId && keyPath ? { issuer, keyId, keyPath } : undefined;
}
