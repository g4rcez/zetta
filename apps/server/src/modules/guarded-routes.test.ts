import { expect, test } from "bun:test";

import { createAguiRoutes } from "./agui/routes";
import { createBotImportRoutes } from "./bot-import/routes";
import { createComputerRoutes } from "./computer/routes";
import { createConnectionRoutes } from "./connections/routes";
import { createEngineAccountRoutes } from "./engine-accounts/routes";
import { AccessError } from "./identity/access";
import { createKnowledgeRoutes } from "./knowledge/routes";
import { createMemoryRoutes } from "./memory/routes";
import { createPreferenceRoutes } from "./preferences/routes";
import { createPushRoutes } from "./push/routes";

const ORIGIN = "https://app.example.invalid";
const signedOut = {
  access: {
    requireActive: async () => {
      throw new AccessError("SIGN_IN_REQUIRED");
    },
  },
} as never;
type App = { handle(request: Request): Response | Promise<Response> };

/** Each route group, with one read and one write of it. */
const GROUPS: [string, App, read: string, method: string, write: string][] = [
  ["agui", createAguiRoutes(signedOut, [ORIGIN]), "agui-agents", "POST", "agui-agents"],
  [
    "bot-import",
    createBotImportRoutes(signedOut, [ORIGIN]),
    "bot-import/grok",
    "POST",
    "bot-import/grok/analyze",
  ],
  ["computer", createComputerRoutes(signedOut, [ORIGIN]), "computer/vms", "POST", "computer/vms"],
  [
    "connections",
    createConnectionRoutes(signedOut, [ORIGIN]),
    "connections",
    "POST",
    "connections",
  ],
  [
    "engine-accounts",
    createEngineAccountRoutes(signedOut, [ORIGIN]),
    "engine-accounts/",
    "POST",
    "engine-accounts/limits/refresh",
  ],
  ["knowledge", createKnowledgeRoutes(signedOut, [ORIGIN]), "knowledge", "PUT", "knowledge"],
  ["memory", createMemoryRoutes(signedOut, [ORIGIN]), "memory", "PUT", "memory/an-item"],
  [
    "preferences",
    createPreferenceRoutes(signedOut, [ORIGIN]),
    "preferences",
    "PATCH",
    "preferences",
  ],
  ["push", createPushRoutes(signedOut, [ORIGIN]), "push", "POST", "push/test"],
];
const send = async (app: App, method: string, path: string, origin?: string) => {
  const res = await app.handle(
    new Request(`${ORIGIN}/api/${path}`, {
      method,
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      ...(method === "GET" ? {} : { body: "{}" }),
    }),
  );
  const body = (await res.json()) as { error: { code: string } };
  return { status: res.status, code: body.error.code };
};

test.each(GROUPS)(
  "%s: a write from another site is refused before anything else",
  async (_name, app, _read, method, write) => {
    expect(await send(app, method, write)).toEqual({ status: 403, code: "UNTRUSTED_ORIGIN" });
    expect(await send(app, method, write, "https://other.example.invalid")).toEqual({
      status: 403,
      code: "UNTRUSTED_ORIGIN",
    });
  },
);

test.each(GROUPS)(
  "%s: a person who is not signed in can neither read nor write",
  async (_name, app, read, method, write) => {
    expect(await send(app, "GET", read)).toEqual({ status: 401, code: "SIGN_IN_REQUIRED" });
    expect(await send(app, method, write, ORIGIN)).toEqual({
      status: 401,
      code: "SIGN_IN_REQUIRED",
    });
  },
);
