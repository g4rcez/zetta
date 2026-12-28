/**
 * Reads a remote site's body with a hard limit, so it can never fill the server's memory. It stops at the first chunk that takes the total
 * above `max`, drops that chunk and says `truncated`: the caller decides whether a cut body is an error. A failed read is thrown.
 */
export async function readCapped(body: ReadableStream<Uint8Array>, max: number) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks), truncated: false };
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return { bytes: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(value);
  }
}
