import { expect, test } from "bun:test";
import { readCapped } from "./http-body";

const bodyOf = (...chunks: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
        c.close();
      },
    }),
  ).body!;

test("a body below the limit is read whole", async () => {
  const r = await readCapped(bodyOf("abc", "de"), 6);
  expect(r.bytes.toString()).toBe("abcde");
  expect(r.truncated).toBe(false);
});

test("a body of exactly the limit is not cut", async () => {
  const r = await readCapped(bodyOf("abc", "def"), 6);
  expect(r.bytes.toString()).toBe("abcdef");
  expect(r.truncated).toBe(false);
});

test("the chunk that passes the limit is dropped and the site is told to stop", async () => {
  let stopped = false;
  const endless = new ReadableStream<Uint8Array>({
    pull: (c) => c.enqueue(new TextEncoder().encode("abcd")),
    cancel: () => {
      stopped = true;
    },
  });
  const r = await readCapped(endless, 10);
  expect(r.bytes.toString()).toBe("abcdabcd");
  expect(r.truncated).toBe(true);
  expect(stopped).toBe(true);
});

test("an empty body gives no bytes", async () => {
  const r = await readCapped(bodyOf(), 6);
  expect(r.bytes.length).toBe(0);
  expect(r.truncated).toBe(false);
});

test("a read that fails is thrown", async () => {
  const broken = new ReadableStream<Uint8Array>({
    pull: (c) => c.error(new Error("connection lost")),
  });
  await expect(readCapped(broken, 6)).rejects.toThrow("connection lost");
});

test("a site that refuses to stop still gives the cut body", async () => {
  const stubborn = new ReadableStream<Uint8Array>({
    pull: (c) => c.enqueue(new TextEncoder().encode("abcd")),
    cancel: () => Promise.reject(new Error("no")),
  });
  const r = await readCapped(stubborn, 5);
  expect(r.bytes.toString()).toBe("abcd");
  expect(r.truncated).toBe(true);
});
