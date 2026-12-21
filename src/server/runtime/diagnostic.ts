/** Drain library diagnostics concurrently, exposing only the worker's short code. */
export async function diagnostic(stream: ReadableStream<Uint8Array>, loading?: (name: string) => void) {
  const decoder = new TextDecoder()
  let tail = ""
  for await (const chunk of stream) {
    tail = (tail + decoder.decode(chunk.subarray(-2048), { stream: true })).slice(-2048)
    if (loading) {
      const module = [...tail.matchAll(/^batteryland\.loading ([\w.-]{1,80})\r?\n/gm)].at(-1)?.[1]
      if (module) loading(module)
    }
  }
  const match = /^batteryland\.failure ([a-z_]+(?:\.[a-z_]+)?) ([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*$/m.exec(tail)
  return match ? ` · ${match[1]} / ${match[2]}` : ""
}
