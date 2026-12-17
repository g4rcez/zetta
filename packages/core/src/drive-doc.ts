/**
 * What the server and the page agree on for a document edited together (plans/035 b, apps/server/src/modules/drive/doc-hub.ts): the
 * name of the shared text, the codes a socket is closed with, and the frames that cross it. Bytes (a Yjs update, where a person is)
 * travel as base64 in a JSON frame.
 */

/** The name of the shared text inside the Yjs document. */
export const DOC_TEXT = "md";

/** Why a socket is closed. `noAccess` is final; `reopen` means open it again (the right to edit changed); `tooBusy` waits longer. */
export const DOC_CLOSE = { noAccess: 4401, reopen: 4402, tooBusy: 4429 } as const;

export type DocRole = "edit" | "read";
export type DocErrorCode = "READ_ONLY" | "TOO_LARGE" | "INVALID" | "RATE_LIMITED";

/** What the server sends. */
export type DocServerMessage =
  | { t: "hello"; self: string; role: DocRole; seq: number; state: string }
  | { t: "update"; u: string; from: string }
  | { t: "aware"; a: string; from: string }
  | { t: "reload" }
  | { t: "error"; code: DocErrorCode };

/** What a page sends: an edit, or where the person is. */
export type DocClientMessage = { t: "update"; u: string } | { t: "aware"; a: string };
