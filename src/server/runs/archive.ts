import { join } from "node:path"
import { makeZip } from "client-zip"
import { downloadPrefix } from "../../contracts/http/format"
import type { RunDetail } from "../../contracts/http/runs"
import { UserError } from "../errors"
import { attachment, checkedFile, runDirectory } from "../storage/artifacts"
import { fileDigest } from "./outcome"

/** 把运行目录里的产物连同运行记录打包；校验清单在打包时计算。 */
export async function downloadRun(dataDir: string, run: RunDetail, signal: AbortSignal) {
  if (run.state !== "succeeded") throw new UserError("仅已完成的运行有完整归档。", 409)
  const dir = runDirectory(dataDir, run.id)
  const entries = new Map<string, Bun.BunFile | string>()
  const checksums: string[] = []
  for (const item of run.artifacts) {
    signal.throwIfAborted()
    try {
      entries.set(item.name, await checkedFile(dir, item))
      checksums.push(`${await fileDigest(join(dir, item.name))}  ${item.name}\n`)
    } catch {
      throw new UserError(`${item.name} 丢失或无法读取，请核对持久目录和备份。`, 409)
    }
  }
  const summary = JSON.stringify(
    {
      format: "batteryland.run.v1",
      id: run.id,
      number: run.number,
      name: run.name,
      experimentId: run.experimentId,
      revision: run.revision,
      dataset: run.dataset,
      version: run.version,
      split: run.split,
      counts: run.counts,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      events: run.events,
      artifacts: run.artifacts,
    },
    null,
    2,
  )
  checksums.push(`${new Bun.CryptoHasher("sha256").update(summary).digest("hex")}  run.json\n`)
  signal.throwIfAborted()
  entries.set("run.json", summary)
  entries.set("SHA256SUMS", checksums.join(""))
  // Stream directly to the caller. No persistent copy of the archive or of model weights.
  const lastModified = run.finishedAt ?? run.createdAt
  const items = Array.from(entries, ([name, input]) => ({ name, input, lastModified, mode: 0o600 }))
  return new Response(makeZip(items, { compress: true }), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": attachment(`${downloadPrefix(run)}.zip`),
    },
  })
}
