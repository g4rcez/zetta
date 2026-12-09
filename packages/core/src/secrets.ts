/** Formats only a real credential has, found by one regular expression each: provider key prefixes and private keys. */
const KEY_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const isTokenChar = (code: number) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95 ||
  code === 45;

/**
 * A JWT: `\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.`. A pattern with that shape starts over at every `eyJ` and
 * scans to the end of the run each time, which takes quadratic time on text made of many openers. Here each maximal
 * run of token characters is looked at once: all the openers inside it end at the same place.
 */
function hasJwt(text: string) {
  const runs = /[A-Za-z0-9_-]{13,}/g;
  for (let run = runs.exec(text); run; run = runs.exec(text)) {
    const start = run.index;
    const end = start + run[0].length;
    if (text.charCodeAt(end) !== 46) continue;
    let open = false;
    for (let at = start; at <= end - 13 && !open; at++)
      open = text.startsWith("eyJ", at) && (at === start || text.charCodeAt(at - 1) === 45);
    if (!open) continue;
    let second = end + 1;
    while (isTokenChar(text.charCodeAt(second))) second++;
    if (second - end - 1 >= 10 && text.charCodeAt(second) === 46) return true;
  }
  return false;
}

const OTHER_SECRETS = [
  /\b[A-Fa-f0-9]{40,}\b/,
  /(password|passwd|secret|api[_ -]?key|token)\s*(is|=|:)\s*\S{6,}/i,
];

/** True when the text looks like it contains a credential. The server never stores such text as memory or instructions; the chat composer warns before sending it. */
export const looksSecret = (text: string) =>
  hasKeyFormat(text) || OTHER_SECRETS.some((r) => r.test(text));
/** Stricter test for code and data files: only credential formats (provider keys, private keys, JWTs), not hashes or `token = ...` assignments (common in scripts). */
export function hasKeyFormat(text: string) {
  return KEY_PATTERNS.some((r) => r.test(text)) || hasJwt(text);
}
