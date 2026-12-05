/**
 * What a sign-in panel says after an action. A `key` is translated where it is shown, so it follows a language that finishes loading after
 * the redirect's result was read; `text` is a sentence that is already final (the server's own words).
 */
export type Notice<Key extends string> =
  | { tone: "success" | "info"; key: Key }
  | { tone: "success" | "info"; text: string };

/** The key of the sentence for a failure code the server answered, or undefined for a code this app does not know. */
export const reasonKey = <Table extends Record<string, string>>(
  table: Table,
  code: string | null | undefined,
) => (code && Object.hasOwn(table, code) ? table[code as keyof Table] : undefined);
