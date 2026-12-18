import { type UploadPlan, uploadChunkBytes } from "../../../contracts/http/uploads"
import { request } from "../../api/http"

export interface UploadSelection {
  name: string
  group: string
  omitted: number
  flat: boolean
  files: { group: string; file: File }[]
}

export function prepareFiles(files: File[], flat: boolean): UploadSelection {
  const selected: UploadSelection = { name: "", group: "", omitted: 0, flat, files: [] }
  for (const file of files) {
    const path = file.webkitRelativePath.split("/")
    const group = flat ? (file.name.endsWith("_labels.json") ? "Life labels" : "") : path[1]
    if (
      (!flat && (path.length !== 3 || !group || group.startsWith("."))) ||
      file.name.startsWith(".") ||
      (group === "Life labels" ? !file.name.endsWith("_labels.json") : !/\.pkl$/i.test(file.name))
    ) {
      selected.omitted++
      continue
    }
    if (!flat) selected.name = path[0] ?? ""
    else if (group === "Life labels" && !selected.group) selected.group = file.name.slice(0, -"_labels.json".length)
    selected.files.push({ group: group ?? "", file })
  }
  if (flat) selected.name = selected.group
  return selected
}

export function buildPlan(selection: UploadSelection, name: string, group: string): UploadPlan {
  return {
    name: name.trim(),
    files: selection.files.map((item) => ({
      group: item.group || group.trim(),
      name: item.file.name,
      bytes: item.file.size,
    })),
  }
}

export interface UploadProgress {
  file: string
  index: number
  sent: number
  finishing: boolean
}

export function cancelTransfer(id: string) {
  return request<void>(`uploads/${id}`, { method: "DELETE", keepalive: true })
}

export async function transfer(
  selection: UploadSelection,
  plan: UploadPlan,
  signal: AbortSignal,
  onProgress: (status: UploadProgress) => void,
) {
  const { id } = await request<{ id: string }>("uploads", { method: "POST", body: JSON.stringify(plan) })
  let sent = 0
  try {
    for (const [index, { file }] of selection.files.entries()) {
      for (let offset = 0; offset < file.size; offset += uploadChunkBytes) {
        signal.throwIfAborted()
        const end = Math.min(file.size, offset + uploadChunkBytes)
        await request<void>(`uploads/${id}/${index}?offset=${offset}`, {
          method: "PUT",
          signal,
          headers: { "Content-Type": "application/octet-stream" },
          body: file.slice(offset, end),
        })
        sent += end - offset
        onProgress({ file: file.name, index, sent, finishing: false })
      }
    }
    signal.throwIfAborted()
    onProgress({ file: "", index: selection.files.length, sent, finishing: true })
    return await request<{ id: string }>(`uploads/${id}/finish`, { method: "POST" })
  } catch (error) {
    await cancelTransfer(id).catch(() => {})
    throw error
  }
}
