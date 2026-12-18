import { useQuery } from "@tanstack/react-query"
import { clientSplits, isFederated } from "../../../contracts/compute/federation"
import { isTransfer, sourceMismatch } from "../../../contracts/compute/transfer"
import { missingGroups } from "../../../contracts/http/datasets"
import type { Devices } from "../../../contracts/http/devices"
import { deviceWarning } from "../../../contracts/http/devices"
import {
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
  type Partition,
  type SampleSummary,
} from "../../../contracts/http/experiments"
import { needsScale } from "../../../contracts/http/weights"
import { request } from "../../api/http"
import { modelsQuery, weightsQuery } from "../models/queries"
import { sourcesQuery } from "../transfer/queries"
import { configurationIssue, partitionIssue } from "./eligibility"
import { partitionsQuery } from "./queries"

/** Query only the sampled training union when a transfer experiment uses less than the full pool. */
export function useExperimentInputs(config: ExperimentConfig | undefined, visible: boolean) {
  const inference = isOnnx(config) ? config : undefined
  const weightConfig = isWeightEvaluation(config) ? config : undefined
  const evaluation = isEvaluation(config)
  const transfer = isTransfer(config) ? config : undefined
  const federation = isFederated(config) ? config : undefined
  const splitIds = federation ? clientSplits(federation) : undefined
  const parts = useQuery({
    ...partitionsQuery({
      model: inference?.model_asset_id,
      source: transfer?.source_run_id,
      clients: splitIds,
      role: evaluation ? evaluationRole(config) : undefined,
      weights: weightConfig?.weight_run_id,
    }),
    enabled: visible,
  })
  const options = parts.data ?? []
  // The scope of an evaluation is narrower than that of a training draft.
  const baselines = useQuery({ ...partitionsQuery(), enabled: visible && evaluation })
  const first = (evaluation ? baselines.data : options)?.find((p) => !partitionIssue({ ...p, overlap: undefined }))
  const selected = options.find((p) => p.id === config?.split_id && p.versionId === config.dataset_version_id)
  const size = transfer && Math.max(...transfer.target_train_sizes)
  const seed = transfer?.seed
  const repeats = transfer?.seed_repeats ?? 1
  const partial = !!(
    selected &&
    size &&
    size > 0 &&
    size < selected.counts.train &&
    !selected.overlap &&
    !missingGroups(selected.counts).length
  )
  const sample = useQuery({
    queryKey: ["partitions", "sample", selected?.id, size, seed, repeats],
    enabled: visible && partial,
    queryFn: ({ signal }) =>
      request<SampleSummary>(`partitions/${selected?.id}/sample?size=${size}&seed=${seed}&repeats=${repeats}`, {
        signal,
      }),
    staleTime: 3000,
  })
  const sampled = partial ? sample.data : undefined
  const part = selected && sampled ? { ...selected, ...sampled } : selected
  const clients = splitIds?.map((id, i) => (i === 0 ? part : options.find((p) => p.id === id))) ?? []
  const participants = clients.filter((p): p is Partition => !!p)
  const devices = useQuery({
    queryKey: ["devices"],
    enabled: visible && !!config && !inference,
    queryFn: ({ signal }) => request<Devices>("devices", { signal }),
    staleTime: 4000,
    refetchInterval: 5000,
  })
  const assets = useQuery({ ...modelsQuery, enabled: visible && !!inference })
  const asset = assets.data?.find((m) => m.id === inference?.model_asset_id)
  const checkpoints = useQuery({ ...weightsQuery, enabled: visible && !!weightConfig })
  const weightRun = checkpoints.data?.find((item) => item.id === weightConfig?.weight_run_id)
  const sources = useQuery({ ...sourcesQuery, enabled: visible && !!transfer })
  const source = sources.data?.find((s) => s.id === transfer?.source_run_id)
  const weights = source?.weights.find(
    (w) => w.name === transfer?.source_checkpoint && w.digest === transfer?.source_sha256,
  )
  const queries = [
    parts,
    ...(partial ? [sample] : []),
    ...(transfer ? [sources] : []),
    ...(inference ? [assets] : []),
    ...(weightConfig ? [checkpoints] : []),
  ]
  const loading = queries.some((q) => q.isPending)
  const error = queries.find((q) => q.error)?.error
  const retry = () => {
    for (const query of queries) if (query.error) void query.refetch()
  }

  function resolveWarning() {
    if (!config || loading || error) return
    const warning = deviceWarning(config.device, devices.data)
    if (warning) return { message: warning }
    if (inference && asset?.manifest?.modelSha256 !== inference.model_sha256)
      return { message: "本机缺少与配置匹配的模型，请从模型库重新创建推理实验。" }
    if (
      inference &&
      asset?.manifest &&
      (asset.manifest.shape[1] !== inference.early_cycles || asset.manifest.shape[3] !== inference.points_per_cycle)
    )
      return { message: `模型固定输入为 [${asset.manifest.shape.join(", ")}]，请恢复与模型匹配的记录数和采样点。` }
    if (weightConfig) {
      if (
        !weightRun?.weights.some(
          (item) => item.digest === weightConfig.model_sha256 && item.name === weightConfig.checkpoint,
        )
      )
        return { message: "未找到与摘要一致的归档权重。请从模型库重新选择。" }
      if (needsScale(weightRun)) return { message: "此权重没有标签缩放参数，请选择微调。" }
      const shape = weightRun.config
      if (
        shape.model !== weightConfig.model ||
        shape.early_cycles !== weightConfig.early_cycles ||
        shape.points_per_cycle !== weightConfig.points_per_cycle
      )
        return {
          message: `原始网络是 ${shape.model}，需要 [1, ${shape.early_cycles}, 3, ${shape.points_per_cycle}] 输入。`,
        }
    }
    if (transfer) {
      if (!source || !weights) return { message: "未找到与摘要一致的源权重，请重新选择源模型。" }
      const mismatch = sourceMismatch(transfer, source)
      if (mismatch) return { message: mismatch }
    }
    return configurationIssue(config, federation ? clients : [part])
  }
  const issue = resolveWarning()
  return {
    first,
    part,
    options,
    clients,
    participants,
    splitIds,
    asset,
    weightRun,
    source,
    weights,
    devices: devices.data,
    sampled,
    inference,
    transfer,
    federation,
    issue,
    loading,
    error,
    retry,
  }
}
