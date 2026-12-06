// The launcher token: the secret the supervisor reports to the server with. It lives in the .env next to docker-compose.yml, which compose
// reads and hands to the server (docker-compose.yml, ZETTA_LAUNCHER_TOKEN), so the server and this program share it without a database.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { readEnv, upsertEnv } from "../env-file";
import type { ZettaPaths } from "./install";

const KEY = "ZETTA_LAUNCHER_TOKEN";
/** The server ignores a shorter one. */
const MIN = 32;

/** The token in the .env, or `undefined` when there is none (or it is too short to count). */
export function readToken(paths: ZettaPaths): string | undefined {
  if (!existsSync(paths.rootEnv)) return undefined;
  const token = readEnv(readFileSync(paths.rootEnv, "utf8"), KEY)?.replace(/^["']|["']$/g, "");
  return token && token.length >= MIN ? token : undefined;
}

/** Keeps the token that is there, or writes a new one. The file stays private (it holds the database password too). */
export function ensureToken(paths: ZettaPaths): { token: string; created: boolean } {
  const existing = readToken(paths);
  if (existing) return { token: existing, created: false };
  const token = randomBytes(32).toString("base64url");
  const text = existsSync(paths.rootEnv) ? readFileSync(paths.rootEnv, "utf8") : "";
  writeFileSync(paths.rootEnv, upsertEnv(text, { [KEY]: token }), { mode: 0o600 });
  chmodSync(paths.rootEnv, 0o600);
  return { token, created: true };
}
