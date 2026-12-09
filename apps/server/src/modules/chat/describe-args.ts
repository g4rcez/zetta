/** Plain text for the arguments of a call a card holds, so the person sees what Approve sends before clicking. */

/** Keys whose value is a credential: the card shows that the argument exists but not what it holds. */
export const HIDDEN_KEY = /token|secret|password|passphrase|api[_-]?key|authorization|cookie/i;
export const HIDDEN = "[hidden]";
export const VALUE_LIMIT = 300;
export const TOTAL_LIMIT = 1500;
/** Text added to a bot's standing instructions: shown up to this long, then a note of how much is left out (the stored change keeps it all). */
export const APPEND_PROMPT_SHOWN = 4000;

/** The text cut to `limit` characters with a visible note of how much is left out. */
export const cutText = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}… ${text.length - limit} more characters` : text;

const compact = (value: unknown) => {
  try {
    return (
      JSON.stringify(value, (key, v: unknown) => (key && HIDDEN_KEY.test(key) ? HIDDEN : v)) ??
      String(value)
    );
  } catch {
    return "[unreadable]";
  }
};

const showValue = (key: string, value: unknown) => {
  if (HIDDEN_KEY.test(key)) return HIDDEN;
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object" && value !== null
        ? compact(value)
        : String(value);
  // A value with several lines keeps them, indented under its key so the next key still starts a line.
  return cutText(text, VALUE_LIMIT).replaceAll("\n", "\n  ");
};

/** One `key: value` line per argument. Empty when there is nothing to show. */
export function describeArgs(args: unknown): string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "";
  const lines = Object.entries(args)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${cutText(key, 60)}: ${showValue(key, value)}`);
  return cutText(lines.join("\n"), TOTAL_LIMIT);
}
