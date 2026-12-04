/**
 * Installing a missing engine from the app: which engines Zetta can download itself, the versions it downloads, and what the web app is
 * told about one. The server (modules/engines) and the web app both read this file, so it keeps to erasable syntax.
 */

export const INSTALLABLE_ENGINES = ["claude-code", "codex", "pi"] as const;
export type InstallableEngine = (typeof INSTALLABLE_ENGINES)[number];

export const isInstallableEngine = (v: unknown): v is InstallableEngine =>
  typeof v === "string" && (INSTALLABLE_ENGINES as readonly string[]).includes(v);

/** The versions Zetta downloads. The same ones the images are built with (`apps/server/Dockerfile`); a test keeps them equal. */
export const ENGINE_VERSIONS: Record<InstallableEngine, string> = {
  "claude-code": "2.1.312",
  codex: "0.163.0",
  pi: "1.8.0",
};

/**
 * How a missing engine can be put in place:
 * `button` Zetta downloads it; `image` bot runs happen in a container image that has to be rebuilt; `manual` the person who runs the
 * computer installs it.
 */
export const SETUP_WAYS = ["button", "image", "manual"] as const;
export type SetupWay = (typeof SETUP_WAYS)[number];

export const INSTALL_PHASES = ["idle", "installing", "failed"] as const;
export type InstallPhase = (typeof INSTALL_PHASES)[number];

/** Where the program a bot would run comes from. */
export const ENGINE_SOURCES = ["computer", "zetta", "image"] as const;
export type EngineSource = (typeof ENGINE_SOURCES)[number];

export type EngineSetup = {
  way: SetupWay;
  phase: InstallPhase;
  /** Why the last install failed, in words safe to show. */
  error: string | null;
  /** The command for the person who runs the computer (`image` and `manual`, and as a fallback when a download fails). */
  command: string | null;
};

/** What one person may do about a missing engine, and what they already asked for. */
export type EngineInstallRights = { may: "install" | "ask"; requested: InstallableEngine[] };

/** Where the web app sets an engine up. */
export const engineSetupPath = (engine: string) =>
  `/studio/accounts?engine=${encodeURIComponent(engine)}`;
