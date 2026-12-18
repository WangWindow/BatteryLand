import { makeZip } from "client-zip"
import { expectedArtifacts, type RunDetail, type RunReport } from "../../contracts/http/runs"
import { UserError } from "../errors"
import { checkedFile, runDirectory } from "../storage/artifacts"

export async function verifiedArtifacts(dataDir: string, run: RunReport, signal: AbortSignal) {
  if (run.state !== "succeeded") throw new UserError("仅已完成的运行有完整归档。", 409)
  const dir = runDirectory(dataDir, run.id)
  const files = new Map<string, Bun.BunFile>()
  for (const name of expectedArtifacts(run)) {
    signal.throwIfAborted()
    const item = run.artifacts.find((entry) => entry.name === name)
    if (!item) throw new UserError(`归档缺少 ${name}，请检查备份。`, 409)
    try {
      files.set(name, await checkedFile(dir, item))
    } catch {
      throw new UserError(`${name} 丢失或校验失败，请核对持久目录和备份。`, 409)
    }
  }
  if (files.size !== run.artifacts.length) throw new UserError("归档清单与运行类型不符。", 409)
  return files
}

export async function downloadRun(dataDir: string, run: RunDetail, signal: AbortSignal) {
  const files = await verifiedArtifacts(dataDir, run, signal)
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
  const checksums =
    run.artifacts.map((item) => `${item.digest}  ${item.name}\n`).join("") +
    `${new Bun.CryptoHasher("sha256").update(summary).digest("hex")}  run.json\n`
  signal.throwIfAborted()
  const entries = new Map<string, Bun.BunFile | string>(files)
  entries.set("run.json", summary)
  entries.set("SHA256SUMS", checksums)
  // Stream directly to the caller. No persistent copy of the archive or of model weights.
  const lastModified = run.finishedAt ?? run.createdAt
  const items = Array.from(entries, ([name, input]) => ({ name, input, lastModified, mode: 0o600 }))
  return new Response(makeZip(items, { compress: true }), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="BatteryLand-R${run.number}.zip"`,
    },
  })
}
