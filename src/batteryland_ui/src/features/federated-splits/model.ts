import { ApiError } from "../../api/client"
import type { FederatedSplit, FederatedSplitGenerate } from "../../api/types"

export const federatedMethods = ["random", "by_dataset", "by_dataset_ratio", "dirichlet"] as const
export type FederatedMethod = (typeof federatedMethods)[number]

export const methodLabels: Record<FederatedMethod, string> = {
  random: "随机等分",
  by_dataset: "按数据集",
  by_dataset_ratio: "按数据集加比例",
  dirichlet: "Dirichlet 分布",
}

export const methodHints: Record<FederatedMethod, string> = {
  random: "打乱训练成员后均分成若干个客户端，各客户端数量至多相差 1。",
  by_dataset: "每个数据集整体作为一个客户端，客户端名称即数据集名称。",
  by_dataset_ratio: "每个数据集先保留一定比例的成员，其余成员重新分给客户端。",
  dirichlet: "按 Dirichlet 分布随机分配成员，客户端大小通常不均。",
}

/** Everything the create form edits; numbers stay as text until validation. */
export type FederatedForm = {
  name: string
  base_split_id: string
  base_split_version: number | null
  method: FederatedMethod
  client_count: string
  ratio: string
  alpha: string
  seed: string
}

export const emptyFederatedForm: FederatedForm = {
  name: "",
  base_split_id: "",
  base_split_version: null,
  method: "random",
  client_count: "4",
  ratio: "0.5",
  alpha: "1",
  seed: "",
}

export type FederatedField = "name" | "base_split" | "client_count" | "ratio" | "alpha" | "seed"
export type FederatedFormErrors = Partial<Record<FederatedField, string>>

function parseInteger(raw: string): number | null {
  return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null
}

function parseNumber(raw: string): number | null {
  const value = Number(raw.trim())
  return raw.trim() && Number.isFinite(value) ? value : null
}

function needsClientCount(method: FederatedMethod): boolean {
  return method === "random" || method === "dirichlet"
}

/** Client-side mirror of the API's parameter rules; `requireName` only gates the final save. */
export function validateForm(
  form: FederatedForm,
  { requireName = true }: { requireName?: boolean } = {},
): FederatedFormErrors {
  const errors: FederatedFormErrors = {}
  if (requireName && !form.name.trim()) errors.name = "请输入名称"
  if (!form.base_split_id || form.base_split_version == null) errors.base_split = "请选择基础划分"
  if (needsClientCount(form.method)) {
    const count = parseInteger(form.client_count)
    if (count == null) errors.client_count = "请输入客户端数量"
    else if (count < 2 || count > 10_000) errors.client_count = "客户端数量需在 2 到 10000 之间"
  }
  if (form.method === "by_dataset_ratio") {
    const ratio = parseNumber(form.ratio)
    if (ratio == null) errors.ratio = "请输入保留比例"
    else if (ratio < 0 || ratio > 1) errors.ratio = "保留比例需在 0 到 1 之间"
  }
  if (form.method === "dirichlet") {
    const alpha = parseNumber(form.alpha)
    if (alpha == null || alpha <= 0) errors.alpha = "Alpha 需为大于 0 的数"
  }
  if (form.seed.trim()) {
    const seed = parseInteger(form.seed)
    if (seed == null || seed >= 2 ** 32) errors.seed = "种子需为 0 到 4294967295 之间的整数"
  }
  return errors
}

/** The preview can run before a name exists; only the generation parameters gate it. */
export function previewValid(form: FederatedForm): boolean {
  return Object.keys(validateForm(form, { requireName: false })).length === 0
}

/** The request body for preview and create; empty optionals are sent as null. */
export function buildBody(form: FederatedForm, seedFallback?: number): FederatedSplitGenerate {
  const seed = form.seed.trim() ? parseInteger(form.seed) : (seedFallback ?? null)
  return {
    name: form.name,
    base_split_id: form.base_split_id,
    base_split_version: form.base_split_version ?? 1,
    method: form.method,
    client_count: needsClientCount(form.method) ? parseInteger(form.client_count) : null,
    ratio: form.method === "by_dataset_ratio" ? parseNumber(form.ratio) : null,
    alpha: form.method === "dirichlet" ? parseNumber(form.alpha) : null,
    seed,
  }
}

/** Reproduce a stored partition through the preview endpoint from its stored parameters. */
export function storedPreviewBody(split: FederatedSplit): FederatedSplitGenerate | null {
  if (!split.base_split_id || split.base_split_version == null) return null
  return {
    name: split.name,
    base_split_id: split.base_split_id,
    base_split_version: split.base_split_version,
    method: split.method,
    client_count: split.client_count,
    ratio: split.ratio,
    alpha: split.alpha,
    seed: split.seed,
  }
}

function mapFieldPath(path: string): FederatedField | null {
  const key = path.startsWith("body.") ? path.slice(5) : path
  if (key === "name") return "name"
  if (key === "base_split_id" || key === "base_split_version") return "base_split"
  if (key === "client_count" || key === "ratio" || key === "alpha" || key === "seed") return key
  return null
}

/** Map API validation errors onto form fields; messages addressing no single field stay general. */
export function fieldErrorsFromApi(error: unknown): FederatedFormErrors {
  if (!(error instanceof ApiError)) return {}
  const errors: FederatedFormErrors = {}
  for (const field of error.fields) {
    const mapped = mapFieldPath(field.path)
    if (mapped && !errors[mapped]) errors[mapped] = field.message
  }
  return errors
}

/** Messages from API validation errors that address no single form field. */
export function generalApiMessages(error: unknown): string[] {
  if (!(error instanceof ApiError)) return error instanceof Error ? [error.message] : []
  return error.fields.filter((field) => !mapFieldPath(field.path)).map((field) => field.message)
}

/** "最小 / 中位 / 最大" for a client's life labels, or "—" when the labels are unknown. */
export function labelRangeText(labels: {
  minimum: number | null
  median: number | null
  maximum: number | null
}): string {
  const format = (value: number | null) =>
    value == null ? "—" : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value)
  const text = `${format(labels.minimum)} / ${format(labels.median)} / ${format(labels.maximum)}`
  return text === "— / — / —" ? "—" : text
}
