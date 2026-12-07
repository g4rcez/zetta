import { decodeData, encodeData, parseControl, TunnelEnd } from "@zetta/core/device-tunnel";
import type { DeviceHub, DeviceSocket } from "../modules/devices/hub";

/**
 * A computer that carries connections, for tests: it answers `open` by echoing upper-cased bytes, using the same stream end the real
 * app uses. `refuse` makes it refuse every open with that reason.
 */
export function carrier(hub: DeviceHub, id: string, refuse?: string) {
  const opens: { host: string; port: number; bot: string; botId: string }[] = [];
  const ends = new Map<number, TunnelEnd>();
  const s: DeviceSocket & { closed: number } = {
    closed: 0,
    close() {
      this.closed++;
    },
    send(data) {
      if (typeof data !== "string") {
        const frame = decodeData(data);
        if (frame) ends.get(frame.stream)?.receive(Buffer.from(frame.bytes));
        return;
      }
      const c = parseControl(data);
      if (!c) return;
      if (c.type === "open") {
        opens.push({ host: c.host, port: c.port, bot: c.bot, botId: c.botId });
        if (refuse) {
          queueMicrotask(() =>
            hub.receive(id, JSON.stringify({ type: "refused", stream: c.stream, code: refuse })),
          );
          return;
        }
        const end: TunnelEnd = new TunnelEnd({
          data: (chunk) => hub.receive(id, encodeData(c.stream, chunk)),
          credit: (bytes) =>
            hub.receive(id, JSON.stringify({ type: "credit", stream: c.stream, bytes })),
          end: () => hub.receive(id, JSON.stringify({ type: "end", stream: c.stream })),
          close: () => hub.receive(id, JSON.stringify({ type: "close", stream: c.stream })),
        });
        end.on("data", (d: Buffer) => end.write(Buffer.from(d.toString().toUpperCase())));
        // The far side will send no more: answer is complete, so this side finishes too (like a site that closes after replying).
        end.on("end", () => end.end());
        end.on("error", () => {});
        ends.set(c.stream, end);
        queueMicrotask(() => hub.receive(id, JSON.stringify({ type: "opened", stream: c.stream })));
      } else if (c.type === "credit") ends.get(c.stream)?.grant(c.bytes);
      else if (c.type === "end") ends.get(c.stream)?.remoteEnded();
      else if (c.type === "close") ends.get(c.stream)?.remoteClosed();
    },
  };
  hub.attach(id, s);
  hub.receive(id, JSON.stringify({ type: "hello", tunnel: true }));
  return { socket: s, opens, ends };
}
