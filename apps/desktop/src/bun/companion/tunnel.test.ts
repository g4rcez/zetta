import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, connect as netConnect, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeData, encodeData } from "@zetta/core/device-tunnel";
import { createApprovals } from "./approvals";
import { dialBun } from "./dial";
import { createSiteGrants, createUsage, DEFAULT_DAILY_CAP, ONCE_MS, siteOf } from "./sites";
import { COOL_OFF_MS, createTunnels, MAX_QUESTIONS } from "./tunnel";

let root = "";
let site: Server;
let sitePort = 0;
const siteSaw: string[] = [];
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "zetta-tunnel-"));
  siteSaw.length = 0;
  // A "site" that echoes what it is sent, in upper case.
  site = createServer((c) => {
    c.on("data", (d) => {
      siteSaw.push(d.toString());
      c.write(d.toString().toUpperCase());
    });
    c.on("error", () => {});
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
  sitePort = (site.address() as { port: number }).port;
});
afterEach(() => {
  site.close();
  rmSync(root, { recursive: true, force: true });
});

const PUBLIC = "93.184.216.34";

function setup(
  options: {
    lookup?: (h: string) => Promise<string[]>;
    now?: () => number;
    idleMs?: number;
  } = {},
) {
  const grants = createSiteGrants(join(root, "sites.json"), options.now);
  const usage = createUsage(join(root, "usage.json"), options.now);
  const approvals = createApprovals({ newId: () => `a${++asked}` });
  let asked = 0;
  const attention: number[] = [];
  const tunnels = createTunnels({
    grants,
    usage,
    approvals,
    serverName: () => "Cloud",
    attention: () => attention.push(1),
    ...(options.idleMs ? { idleMs: options.idleMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    lookup: options.lookup ?? (async () => [PUBLIC]),
    // The checked public address is "dialled" onto the local site.
    dial: () => netConnect({ host: "127.0.0.1", port: sitePort }),
  });
  const sent: (string | Uint8Array)[] = [];
  let on = true;
  const conn = tunnels.attach(
    "s1",
    (d) => sent.push(d),
    () => on,
  );
  const controls = () =>
    sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m));
  const data = (stream: number) =>
    Buffer.concat(
      sent
        .filter((m): m is Uint8Array => typeof m !== "string")
        .map((m) => decodeData(m))
        .filter((f) => f?.stream === stream)
        .map((f) => f!.bytes),
    ).toString();
  const open = (stream: number, host = "www.youtube.com", port = 443) =>
    conn.message(JSON.stringify({ type: "open", stream, host, port, bot: "ops", botId: "b1" }));
  const waitFor = async (check: () => boolean, ms = 2_000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await Bun.sleep(5);
    expect(check()).toBe(true);
  };
  return {
    grants,
    usage,
    approvals,
    conn,
    sent,
    controls,
    data,
    open,
    waitFor,
    attention,
    pause: () => (on = false),
  };
}

describe("siteOf", () => {
  test("joins a site's names and keeps unrelated sites apart", () => {
    expect(siteOf("www.youtube.com")).toBe("youtube.com");
    expect(siteOf("rr3---sn-x.googlevideo.com")).toBe("youtube.com");
    expect(siteOf("i.ytimg.com")).toBe("youtube.com");
    expect(siteOf("youtu.be")).toBe("youtube.com");
    expect(siteOf("pbs.twimg.com")).toBe("x.com");
    expect(siteOf("api.example.com")).toBe("example.com");
    expect(siteOf("www.bbc.co.uk")).toBe("bbc.co.uk");
    expect(siteOf("g1.globo.com.br")).toBe("globo.com.br");
    expect(siteOf("example.com.")).toBe("example.com");
    expect(siteOf("93.184.216.34")).toBe("93.184.216.34");
  });

  test("shared hosting is not one site: allowing one tenant never allows the rest", () => {
    expect(siteOf("alice.github.io")).toBe("alice.github.io");
    expect(siteOf("www.alice.github.io")).toBe("alice.github.io");
    expect(siteOf("alice.github.io")).not.toBe(siteOf("mallory.github.io"));
    expect(siteOf("app-1.vercel.app")).toBe("app-1.vercel.app");
    expect(siteOf("shop.pages.dev")).toBe("shop.pages.dev");
    expect(siteOf("a.b.herokuapp.com")).toBe("b.herokuapp.com");
    expect(siteOf("d111111abcdef8.cloudfront.net")).toBe("d111111abcdef8.cloudfront.net");
    expect(siteOf("bucket-a.s3.amazonaws.com")).toBe("bucket-a.s3.amazonaws.com");
    expect(siteOf("bucket-a.s3.amazonaws.com")).not.toBe(siteOf("bucket-b.s3.amazonaws.com"));
    expect(siteOf("ec2-1-2-3-4.compute-1.amazonaws.com")).toBe(
      "ec2-1-2-3-4.compute-1.amazonaws.com",
    );
    // Country-code suffixes with a short second level.
    expect(siteOf("evil.ne.jp")).toBe("evil.ne.jp");
    expect(siteOf("www.evil.ne.jp")).toBe("evil.ne.jp");
    expect(siteOf("a.b.or.jp")).toBe("b.or.jp");
    // Ordinary sites are unchanged.
    expect(siteOf("www.bit.ly")).toBe("bit.ly");
    expect(siteOf("github.com")).toBe("github.com");
    expect(siteOf("github.io")).toBe("github.io");
  });
});

describe("a connection for the server", () => {
  test("asks once for a new site, then carries bytes both ways", async () => {
    const t = setup();
    t.open(1);
    await t.waitFor(() => t.approvals.list().length === 1);
    const [q] = t.approvals.list();
    expect(q).toMatchObject({
      method: "connect",
      detail: "youtube.com",
      bot: "ops",
      serverName: "Cloud",
      guarded: [],
    });
    expect(t.attention.length).toBe(1);
    t.approvals.decide(q!.id, "always");
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    t.conn.message(encodeData(1, Buffer.from("hello")));
    await t.waitFor(() => t.data(1) === "HELLO");
    expect(siteSaw).toEqual(["hello"]);
    // Allowed for good: the next connection to the same family does not ask.
    t.open(2, "rr1---sn-a.googlevideo.com");
    await t.waitFor(() => t.controls().filter((c) => c.type === "opened").length === 2);
    expect(t.approvals.list()).toEqual([]);
    expect(createSiteGrants(join(root, "sites.json")).allows("s1", "youtube.com")).toBe(true);
    t.conn.closeAll();
  });

  test("ten connections to one new site ask one question", async () => {
    const t = setup();
    for (let i = 1; i <= 10; i++) t.open(i);
    await t.waitFor(() => t.approvals.list().length >= 1);
    await Bun.sleep(30);
    expect(t.approvals.list()).toHaveLength(1);
    t.approvals.decide(t.approvals.list()[0]!.id, "once");
    await t.waitFor(() => t.controls().filter((c) => c.type === "opened").length === 10);
    t.conn.closeAll();
  });

  test("'once' lasts a few minutes, not for good", () => {
    let now = 1_000;
    const grants = createSiteGrants(join(root, "g.json"), () => now);
    grants.allow("s1", "youtube.com", "once");
    expect(grants.allows("s1", "youtube.com")).toBe(true);
    now += ONCE_MS + 1;
    expect(grants.allows("s1", "youtube.com")).toBe(false);
    expect(createSiteGrants(join(root, "g.json")).allows("s1", "youtube.com")).toBe(false);
  });

  test("a denied site, or no answer, is refused", async () => {
    const t = setup();
    t.open(1);
    await t.waitFor(() => t.approvals.list().length === 1);
    t.approvals.decide(t.approvals.list()[0]!.id, "deny");
    await t.waitFor(() => t.controls().some((c) => c.type === "refused"));
    expect(t.controls().at(-1)).toMatchObject({ stream: 1, code: "DENIED" });
    // Stopping the sharing refuses what waits.
    t.open(2, "www.example.com");
    await t.waitFor(() => t.approvals.list().length === 1);
    t.conn.closeAll();
    t.approvals.denyAll();
    await Bun.sleep(20);
    expect(t.controls().filter((c) => c.type === "opened")).toEqual([]);
    expect(siteSaw).toEqual([]);
  });

  test("a site that was just refused is not asked about again at once, and is asked again after a while", async () => {
    let clock = 1_000_000;
    const t = setup({ now: () => clock });
    t.open(1);
    await t.waitFor(() => t.approvals.list().length === 1);
    t.approvals.decide(t.approvals.list()[0]!.id, "deny");
    await t.waitFor(() => t.controls().some((c) => c.code === "DENIED"));
    // A program that tries again gets no new card.
    t.open(2);
    await t.waitFor(() => t.controls().some((c) => c.stream === 2));
    expect(t.controls().find((c) => c.stream === 2)).toMatchObject({ code: "BUSY" });
    expect(t.approvals.list()).toEqual([]);
    expect(t.attention.length).toBe(1);
    clock += COOL_OFF_MS + 1;
    t.open(3);
    await t.waitFor(() => t.approvals.list().length === 1);
    t.approvals.denyAll();
  });

  test("a server cannot have more than a few questions open at once: the rest are refused without a card", async () => {
    const t = setup();
    const sites = ["a.example", "b.example", "c.example", "d.example", "e.example"];
    sites.forEach((host, i) => t.open(i + 1, host));
    await t.waitFor(
      () => t.controls().filter((c) => c.code === "BUSY").length === sites.length - MAX_QUESTIONS,
    );
    expect(t.approvals.list().length).toBe(MAX_QUESTIONS);
    expect(t.attention.length).toBe(MAX_QUESTIONS);
    // Answering one frees a place.
    t.approvals.decide(t.approvals.list()[0]!.id, "once");
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    t.open(9, "z.example");
    await t.waitFor(() => t.approvals.list().length === MAX_QUESTIONS);
    t.conn.closeAll();
    t.approvals.denyAll();
  });

  test("only ports 80 and 443", async () => {
    const t = setup();
    t.open(1, "example.com", 22);
    t.open(2, "example.com", 5432);
    await t.waitFor(() => t.controls().length === 2);
    expect(t.controls().map((c) => c.code)).toEqual(["PORT", "PORT"]);
    expect(t.approvals.list()).toEqual([]);
  });

  test("never a local or private address, by name, by number, or by what a name resolves to", async () => {
    const t = setup({
      lookup: async (h) =>
        h === "sneaky.example.com"
          ? ["10.0.0.5"]
          : h === "mixed.example.com"
            ? [PUBLIC, "192.168.1.9"]
            : [PUBLIC],
    });
    // The person allowed the site; what its names resolve to is still checked, every address of it.
    t.grants.allow("s1", "example.com", "always");
    t.open(1, "localhost");
    t.open(2, "printer.local");
    t.open(3, "127.0.0.1");
    t.open(4, "169.254.169.254");
    t.open(5, "[::1]");
    t.open(6, "sneaky.example.com");
    t.open(7, "mixed.example.com");
    await t.waitFor(() => t.controls().length === 7);
    expect(t.controls().map((c) => c.code)).toEqual(Array(7).fill("BLOCKED"));
    expect(t.approvals.list()).toEqual([]);
    expect(siteSaw).toEqual([]);
  });

  test("before the person answers, a name that resolves to a private address, one that does not exist and an ordinary one look the same: a card, nothing else", async () => {
    const lookedUp: string[] = [];
    const t = setup({
      lookup: async (h) => {
        lookedUp.push(h);
        return h.startsWith("jira.") ? ["10.0.0.5"] : h.startsWith("nope.") ? [] : [PUBLIC];
      },
    });
    t.open(1, "jira.corp.invalid");
    t.open(2, "nope.invalid");
    t.open(3, "ordinary.test");
    await t.waitFor(() => t.approvals.list().length === 3);
    // No answer yet: nothing was refused, and nothing was looked up on this network.
    expect(t.controls()).toEqual([]);
    expect(lookedUp).toEqual([]);
    t.approvals.decide(t.approvals.list()[0]!.id, "once");
    await t.waitFor(() => t.controls().some((c) => c.stream === 1));
    expect(t.controls().find((c) => c.stream === 1)).toMatchObject({ code: "BLOCKED" });
    t.conn.closeAll();
    t.approvals.denyAll();
  });

  test("a name written with anything but letters, digits, dots and hyphens is refused before the person is asked", async () => {
    const t = setup();
    const bad = [
      "www.exa mple.com",
      "evil.com\u202e.exe",
      "a\nb.com",
      "-bad.com",
      "bad-.com",
      "a..b.com",
      "under_score.com",
      "x".repeat(64) + ".com",
      "caf\u00e9.example",
      "2130706433",
      "0177.0.0.1",
      "0x7f.1",
      "127.1",
      "",
    ];
    bad.forEach((host, i) => t.open(i + 1, host));
    await t.waitFor(() => t.controls().length === bad.length);
    expect(t.controls().map((c) => c.code)).toEqual(Array(bad.length).fill("BLOCKED"));
    expect(t.approvals.list()).toEqual([]);
    expect(siteSaw).toEqual([]);
  });

  test("ordinary names, punycode and a trailing dot are fine", async () => {
    const t = setup();
    t.grants.allow("s1", "example.com", "always");
    t.grants.allow("s1", "xn--bcher-kva.example", "always");
    t.open(1, "www.example.com.");
    t.open(2, "xn--bcher-kva.example");
    await t.waitFor(() => t.controls().filter((c) => c.type === "opened").length === 2);
    t.conn.closeAll();
  });

  test("a connection that carries nothing for the idle time is closed, and the server is told", async () => {
    const t = setup({ idleMs: 80 });
    t.grants.allow("s1", "youtube.com", "always");
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    expect(t.conn.count()).toBe(1);
    await t.waitFor(() => t.conn.count() === 0, 1_500);
    expect(t.controls().some((c) => c.type === "close" && c.stream === 1)).toBe(true);
  });

  test("a connection that keeps carrying bytes is not closed for being old", async () => {
    const t = setup({ idleMs: 150 });
    t.grants.allow("s1", "youtube.com", "always");
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    for (let i = 0; i < 6; i++) {
      t.conn.message(encodeData(1, Buffer.from("ping")));
      await Bun.sleep(70);
    }
    expect(t.conn.count()).toBe(1);
    t.conn.closeAll();
  });

  test("a name that does not resolve is asked about like any other, and unreachable once the person has said yes", async () => {
    const t = setup({ lookup: async () => [] });
    t.open(1, "nope.example.com");
    await t.waitFor(() => t.approvals.list().length === 1);
    expect(t.controls()).toEqual([]);
    t.approvals.decide(t.approvals.list()[0]!.id, "once");
    await t.waitFor(() => t.controls().length === 1);
    expect(t.controls()[0]).toMatchObject({ type: "refused", code: "UNREACHABLE" });
  });

  test("nothing opens while sharing is paused", async () => {
    const t = setup();
    t.pause();
    t.open(1);
    await t.waitFor(() => t.controls().length === 1);
    expect(t.controls()[0]).toMatchObject({ code: "DENIED" });
    expect(t.approvals.list()).toEqual([]);
  });

  test("a closed stream id is not reused by a replayed open", async () => {
    const t = setup();
    t.grants.allow("s1", "youtube.com", "always");
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    t.open(1);
    await Bun.sleep(30);
    expect(t.controls().filter((c) => c.type === "opened")).toHaveLength(1);
    t.conn.closeAll();
  });

  test("a site that answers only once the request is complete gets the server's half-close and its answer is carried back", async () => {
    // The site reads until the request ends, then answers: it needs the end of the request, not a hang-up.
    const waiting = createServer({ allowHalfOpen: true }, (c) => {
      let n = 0;
      c.on("data", (d) => (n += d.length));
      c.on("end", () => c.end(`got ${n} bytes`));
      c.on("error", () => {});
    });
    await new Promise<void>((r) => waiting.listen(0, "127.0.0.1", () => r()));
    const port = (waiting.address() as { port: number }).port;
    try {
      const grants = createSiteGrants(join(root, "wait-sites.json"));
      grants.allow("s1", "example.com", "always");
      const tunnels = createTunnels({
        grants,
        usage: createUsage(join(root, "wait-usage.json")),
        approvals: createApprovals(),
        serverName: () => "Cloud",
        lookup: async () => [PUBLIC],
        // The app's own way of connecting, to a site on this machine.
        dial: (_ip, _port) => dialBun("127.0.0.1", port),
      });
      const sent: (string | Uint8Array)[] = [];
      const conn = tunnels.attach(
        "s1",
        (d) => sent.push(d),
        () => true,
      );
      conn.message(
        JSON.stringify({
          type: "open",
          stream: 1,
          host: "example.com",
          port: 443,
          bot: "ops",
          botId: "b1",
        }),
      );
      for (
        let i = 0;
        i < 200 && !sent.some((m) => typeof m === "string" && m.includes("opened"));
        i++
      )
        await Bun.sleep(5);
      conn.message(encodeData(1, Buffer.from("twelve bytes")));
      conn.message(JSON.stringify({ type: "end", stream: 1 }));
      const answered = () =>
        Buffer.concat(
          sent
            .filter((m): m is Uint8Array => typeof m !== "string")
            .map((m) => decodeData(m)!.bytes),
        ).toString();
      for (let i = 0; i < 200 && answered() !== "got 12 bytes"; i++) await Bun.sleep(5);
      expect(answered()).toBe("got 12 bytes");
      // The site finished its answer: the computer says it will send no more.
      for (
        let i = 0;
        i < 200 && !sent.some((m) => typeof m === "string" && m.includes('"end"'));
        i++
      )
        await Bun.sleep(5);
      expect(sent.some((m) => typeof m === "string" && m.includes('"type":"end"'))).toBe(true);
      conn.closeAll();
    } finally {
      waiting.close();
    }
  });

  test("the data cap refuses new connections and cuts running ones", async () => {
    const t = setup();
    t.grants.allow("s1", "youtube.com", "always");
    t.usage.setCap("s1", 20);
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    t.conn.message(encodeData(1, Buffer.from("0123456789abcdefghij0123456789")));
    await t.waitFor(() => t.conn.count() === 0);
    expect(t.usage.remaining("s1")).toBe(0);
    t.open(2);
    await t.waitFor(() => t.controls().some((c) => c.type === "refused"));
    expect(t.controls().at(-1)).toMatchObject({ stream: 2, code: "CAP" });
  });

  test("the cap starts again the next day, and is kept across restarts", () => {
    let now = Date.UTC(2026, 11, 7, 12);
    const usage = createUsage(join(root, "u.json"), () => now);
    expect(usage.cap("s1")).toBe(DEFAULT_DAILY_CAP);
    usage.setCap("s1", 100);
    usage.add("s1", 60);
    usage.flush();
    expect(createUsage(join(root, "u.json"), () => now).remaining("s1")).toBe(40);
    now += 24 * 3_600_000;
    expect(createUsage(join(root, "u.json"), () => now).remaining("s1")).toBe(100);
    expect(createUsage(join(root, "u.json"), () => now).cap("s1")).toBe(100);
  });

  test("closing the connection to the server stops what it carried", async () => {
    const t = setup();
    t.grants.allow("s1", "youtube.com", "always");
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    expect(t.conn.count()).toBe(1);
    t.conn.closeAll();
    expect(t.conn.count()).toBe(0);
  });

  test("the server closing a stream closes the connection to the site", async () => {
    const t = setup();
    t.grants.allow("s1", "youtube.com", "always");
    t.open(1);
    await t.waitFor(() => t.controls().some((c) => c.type === "opened"));
    t.conn.message(JSON.stringify({ type: "close", stream: 1 }));
    await t.waitFor(() => t.conn.count() === 0);
  });

  test("messages that are not about connections are left to the caller", () => {
    const t = setup();
    expect(t.conn.message(JSON.stringify({ id: "1", method: "run", params: {} }))).toBe(false);
    expect(t.conn.message("ping")).toBe(false);
    expect(t.conn.message(new Uint8Array([9, 9]))).toBe(false);
    expect(t.conn.message(JSON.stringify({ type: "open", stream: "x" }))).toBe(false);
  });
});
