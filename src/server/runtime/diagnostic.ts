/** Drain library diagnostics concurrently, exposing only the worker's short code. */
export async function diagnostic(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let tail = ""
  for await (const chunk of stream) {
    tail = (tail + decoder.decode(chunk.subarray(-2048), { stream: true })).slice(-2048)
  }
  const match = /^batteryland\.failure ([a-z_]+(?:\.[a-z_]+)?) ([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*$/m.exec(tail)
  return match ? ` · ${match[1]} / ${match[2]}` : ""
}
