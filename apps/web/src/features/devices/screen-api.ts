import { serverOrigin } from "@/lib/server-origin";
import { withWorkspace } from "@/lib/workspace-scope";

/** Why a picture of a computer's screen could not be had, as the server names it. */
export type ScreenFailure = "DENIED" | "UNREACHABLE" | "UNSUPPORTED" | "UNAVAILABLE" | "OTHER";

export class ScreenError extends Error {
  constructor(
    readonly failure: ScreenFailure,
    readonly status: number,
  ) {
    super(failure);
    this.name = "ScreenError";
  }
}

const KNOWN = new Set<string>(["DENIED", "UNREACHABLE", "UNSUPPORTED", "UNAVAILABLE"]);
const FRAME_TIMEOUT_MS = 20_000;

/** One picture of the computer's screen (a JPEG). Always asked for fresh: it shows what is on the screen now. */
export async function fetchFrame(deviceId: string, signal?: AbortSignal): Promise<Blob> {
  const url = withWorkspace(
    new URL(`/api/devices/${encodeURIComponent(deviceId)}/screen`, serverOrigin()),
  );
  const timeout = AbortSignal.timeout(FRAME_TIMEOUT_MS);
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    let code = "";
    try {
      code = ((await response.json()) as { error?: { code?: string } }).error?.code ?? "";
    } catch {
      /* not JSON */
    }
    throw new ScreenError(KNOWN.has(code) ? (code as ScreenFailure) : "OTHER", response.status);
  }
  const blob = await response.blob();
  if (!blob.type.startsWith("image/")) throw new ScreenError("OTHER", response.status);
  return blob;
}
