/**
 * Remote agents that speak AG-UI (the open agent-to-user protocol, https://ag-ui.com, protocol version 1.0 as published in
 * `@ag-ui/core` 1.0.5). A bot whose engine is `ag-ui` runs on one of them: Zetta posts each run to the agent's address and reads its
 * answer as a stream of events.
 *
 * A registered agent is a `connection` of provider `ag-ui`, the same shape as a model on the person's own server (`compatible`): the
 * label is the agent's name, `config_base_url` its address, `config_model` the framework it is built on (a free label), and the sealed
 * secret the optional `Authorization` header (or the no-header placeholder). The bot names its agent in its `model` column.
 *
 * Only erasable syntax here: the server and the web app both import this file.
 */

/** The engine (`bot.harness`) of a bot that runs on a remote AG-UI agent. */
export const AGUI_HARNESS = "ag-ui";
/** The connection provider of a registered agent. */
export const AGUI_PROVIDER = "ag-ui";
/** The purpose the browser seals the header to (`connection.create:<provider>`, like every connection). */
export const AGUI_HEADER_PURPOSE = "connection.create:ag-ui";
/** A connection always holds a sealed secret: an agent registered without a header is saved with this placeholder, never sent. */
export const AGUI_NO_HEADER = "no-header";
/** Longest values. The address and the framework also fit the CHECK on `connection` (512 and 100). */
export const AGUI_LIMITS = { name: 100, url: 512, framework: 60, header: 8000 } as const;

/** The `Authorization` value to send, or null for the placeholder (send none). */
export const aguiHeader = (secret: string): string | null =>
  secret === "" || secret === AGUI_NO_HEADER ? null : secret;

/** A header value HTTP accepts: visible ASCII and spaces, no line breaks, within the limit. */
export const isHeaderValue = (v: string) =>
  v.length >= 1 && v.length <= AGUI_LIMITS.header && /^[\x20-\x7e]+$/.test(v) && v.trim() === v;

/** The text with every control character turned into a space. */
export const noControl = (v: string) =>
  [...v].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("");

/** A framework label: free words, one line, no control characters. Empty means none. */
export const cleanFramework = (v: string) =>
  noControl(v).replace(/\s+/g, " ").trim().slice(0, AGUI_LIMITS.framework);
