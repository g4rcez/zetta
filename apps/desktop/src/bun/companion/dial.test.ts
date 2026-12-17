import { realpathSync } from "node:fs";
import { delimiter } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import { dialBun } from "./dial";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});
const listen = async (onConnection: (c: import("node:net").Socket) => void) => {
  const s = createServer({ allowHalfOpen: true }, (c) => {
    c.on("error", () => {});
    onConnection(c);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return (s.address() as { port: number }).port;
};
const opened = (d: ReturnType<typeof dialBun>) =>
  new Promise<void>((resolve, reject) => {
    d.once("connect", () => resolve());
    d.once("error", reject);
  });
const collect = (d: ReturnType<typeof dialBun>) =>
  new Promise<Buffer>((resolve) => {
    const parts: Buffer[] = [];
    d.on("data", (c: Buffer) => parts.push(c));
    d.on("end", () => resolve(Buffer.concat(parts)));
  });

describe("dialBun", () => {
  test("connects, sends and receives", async () => {
    const port = await listen((c) => c.on("data", (d) => c.write(d.toString().toUpperCase())));
    const d = dialBun("127.0.0.1", port);
    await opened(d);
    const first = new Promise<string>((r) => d.once("data", (c) => r(String(c))));
    d.write("hello");
    expect(await first).toBe("HELLO");
    d.destroy();
  });

  test("ending its own side leaves the answer to come: half-close", async () => {
    // A site that answers once the request is complete.
    const port = await listen((c) => {
      let n = 0;
      c.on("data", (d) => (n += d.length));
      c.on("end", () => c.end(`got ${n} bytes`));
    });
    const d = dialBun("127.0.0.1", port);
    await opened(d);
    const answer = collect(d);
    d.end("a complete request");
    expect((await answer).toString()).toBe("got 18 bytes");
    d.destroy();
  });

  // Bun's own listening sockets do not keep a connection half-open, so a slow answer needs a real half-open server: Node's.
  // Under `bun run` the first `node` on the PATH is Bun's own stand-in, which is not a Node: it is skipped.
  const node = (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => Bun.which("node", { PATH: dir }))
    .find((candidate) => {
      if (!candidate) return false;
      try {
        return realpathSync(candidate) !== realpathSync(process.execPath);
      } catch {
        return false;
      }
    });
  (node ? test : test.skip)(
    "the answer may come well after the request has ended",
    async () => {
      const script = `
      const net = require("node:net");
      const srv = net.createServer({ allowHalfOpen: true }, (c) => {
        let n = 0;
        c.on("data", (d) => (n += d.length));
        c.on("end", () => setTimeout(() => c.end("got " + n + " bytes"), 150));
        c.on("error", () => {});
      });
      srv.listen(0, "127.0.0.1", () => console.log("PORT " + srv.address().port));
      setTimeout(() => process.exit(0), 15000);
    `;
      const child = Bun.spawn([node!, "-e", script], { stdout: "pipe", stderr: "ignore" });
      try {
        const reader = child.stdout.getReader();
        let text = "";
        while (!/PORT \d+/.test(text))
          text += new TextDecoder().decode((await reader.read()).value);
        const port = Number(/PORT (\d+)/.exec(text)![1]);
        const d = dialBun("127.0.0.1", port);
        await opened(d);
        const answer = collect(d);
        d.end("a complete request");
        expect((await answer).toString()).toBe("got 18 bytes");
        d.destroy();
      } finally {
        child.kill();
      }
    },
    30_000,
  );

  test("a large download reaches a slow reader whole and in order, without being held in memory ahead of it", async () => {
    const big = Buffer.alloc(24_000_000);
    for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) % 251;
    const port = await listen((c) => c.end(big));
    const d = dialBun("127.0.0.1", port);
    await opened(d);
    let total = 0;
    let peakBuffered = 0;
    const hash = new Bun.CryptoHasher("sha256");
    await new Promise<void>((resolve) => {
      d.on("data", (c: Buffer) => {
        total += c.length;
        hash.update(c);
        peakBuffered = Math.max(peakBuffered, d.readableLength);
        // A reader slower than the sender.
        d.pause();
        setTimeout(() => d.resume(), 1);
      });
      d.on("end", () => resolve());
    });
    expect(total).toBe(big.length);
    expect(hash.digest("hex")).toBe(new Bun.CryptoHasher("sha256").update(big).digest("hex"));
    // Reading is paused with the stream: what waits in the stream stays small, not the whole download.
    expect(peakBuffered).toBeLessThan(8_000_000);
    d.destroy();
  }, 60_000);

  test("a large upload is written whole even when the socket takes it in parts", async () => {
    const big = Buffer.alloc(16_000_000, 9);
    let received = 0;
    const done = Promise.withResolvers<number>();
    const port = await listen((c) => {
      c.on("data", (d) => (received += d.length));
      c.on("end", () => done.resolve(received));
    });
    const d = dialBun("127.0.0.1", port);
    await opened(d);
    d.end(big);
    expect(await done.promise).toBe(big.length);
    d.destroy();
  }, 60_000);

  test("a closed port is an error, not a hang", async () => {
    const port = await listen(() => {});
    servers.pop()!.close();
    await Bun.sleep(20);
    const d = dialBun("127.0.0.1", port);
    await expect(opened(d)).rejects.toBeDefined();
  });

  test("the site closing ends the stream; destroying the stream closes the site's connection", async () => {
    const closedAtSite = Promise.withResolvers<void>();
    const port = await listen((c) => c.on("close", () => closedAtSite.resolve()));
    const d = dialBun("127.0.0.1", port);
    await opened(d);
    d.destroy();
    await Promise.race([
      closedAtSite.promise,
      Bun.sleep(3_000).then(() => Promise.reject(new Error("still open"))),
    ]);
    expect(d.destroyed).toBe(true);
  });
});
