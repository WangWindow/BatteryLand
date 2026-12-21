import { useQuery } from "@tanstack/react-query"
import { clientSplits, isFederated } from "../../../contracts/compute/federation"
import { onnxIssue } from "../../../contracts/compute/onnx"
import { defaultSeedRepeats, isTransfer, sourceMismatch, weightMismatch } from "../../../contracts/compute/transfer"
import type { Registry } from "../../../contracts/http/components"
import { missingGroups } from "../../../contracts/http/datasets"
import type { Devices } from "../../../contracts/http/devices"
import { deviceWarning } from "../../../contracts/http/devices"
import {
  type ExperimentConfig,
  evaluationRole,
  isEvaluation,
  isOnnx,
  isWeightEvaluation,
  type SampleSummary,
} from "../../../contracts/http/experiments"
import { request } from "../../api/http"
import { modelsQuery, weightsQuery } from "../models/queries"
import { sourcesQuery } from "../transfer/queries"
import { configurationIssue, partitionIssue } from "./eligibility"
import { partitionsQuery } from "./queries"

/** Query only the sampled training union when a transfer experiment uses less than the full pool. */
export function useExperimentInputs(
  config: ExperimentConfig | undefined,
  visible: boolean,
  registry: Registry | undefined,
  draftCutoff?: number,
) {
  const weightConfig = isWeightEvaluation(config) ? config : undefined
  const graph = isOnnx(config) ? config : undefined
  const models = useQuery({ ...modelsQuery, enabled: visible && !!graph })
  const asset = graph && models.data?.find((item) => item.id === graph.model_asset_id)
  const evaluation = isEvaluation(config)
  const transfer = isTransfer(config) ? config : undefined
  const peers = isFederated(config) ? clientSplits(config) : undefined
  const parts = useQuery({
    ...partitionsQuery({
      peers,
      source: transfer?.source_run_id,
      role: evaluation ? evaluationRole(config) : undefined,
      weights: weightConfig?.weight_run_id ?? asset?.sourceId ?? undefined,
      cutoff: config?.early_cycles ?? draftCutoff,
    }),
    enabled: visible && (!graph || !models.isPending),
  })
  const options = parts.data ?? []
  // The scope of an evaluation is narrower than that of a training draft.
  const baselines = useQuery({ ...partitionsQuery(), enabled: visible && evaluation })
  const first = (evaluation ? baselines.data : options)?.find((p) => !partitionIssue({ ...p, overlap: undefined }))
  const selected = options.find((p) => p.id === config?.split_id && p.versionId === config.dataset_version_id)
  const size = transfer?.target_train_sizes && Math.max(...transfer.target_train_sizes)
  const seed = transfer?.seed
  const repeats = transfer?.seed_repeats ?? defaultSeedRepeats
  const partial = !!(
    selected &&
    size &&
    size > 0 &&
    size < selected.counts.train &&
    !selected.overlap &&
    !missingGroups(selected.counts).length
  )
  const sample = useQuery({
    queryKey: ["partitions", "sample", selected?.id, size, seed, repeats, transfer?.early_cycles],
    enabled: visible && partial,
    queryFn: ({ signal }) =>
      request<SampleSummary>(
        `partitions/${selected?.id}/sample?size=${size}&seed=${seed}&repeats=${repeats}&cutoff=${transfer?.early_cycles}`,
        {
          signal,
        },
      ),
    staleTime: 3000,
  })
  const sampled = partial ? sample.data : undefined
  const part = selected && sampled ? { ...selected, ...sampled } : selected
  const devices = useQuery({
    queryKey: ["devices"],
    enabled: visible && !!config,
    queryFn: ({ signal }) => request<Devices>("devices", { signal }),
    staleTime: 4000,
    refetchInterval: 5000,
  })
  const checkpoints = useQuery({ ...weightsQuery, enabled: visible && !!weightConfig })
  const weightRun = checkpoints.data?.find((item) => item.id === weightConfig?.weight_run_id)
  const sources = useQuery({ ...sourcesQuery, enabled: visible && !!transfer })
  const source = sources.data?.find((s) => s.id === transfer?.source_run_id)
  // 配置只记录权重的位置；摘要由服务端在保存和执行时核对。
  const weights = source?.weights.find((w) => w.name === transfer?.source_checkpoint)
  const queries = [
    parts,
    ...(partial ? [sample] : []),
    ...(transfer ? [sources] : []),
    ...(weightConfig ? [checkpoints] : []),
    ...(graph ? [models] : []),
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
    if (graph) {
      const problem = onnxIssue(asset, graph)
      if (problem) return { message: problem }
    }
    if (weightConfig) {
      if (!weightRun?.weights.some((item) => item.name === weightConfig.checkpoint))
        return { message: "未找到与摘要一致的归档权重。请从模型库重新选择。" }
      const mismatch = weightMismatch(weightConfig, weightRun)
      if (mismatch) return { message: mismatch }
    }
    if (transfer) {
      if (!source || !weights) return { message: "未找到与摘要一致的源权重，请重新选择源模型。" }
      const mismatch = sourceMismatch(transfer, source)
      if (mismatch) return { message: mismatch }
    }
    return configurationIssue(config, peers ? peers.map((id) => options.find((p) => p.id === id)) : [part], registry)
  }
  const found = resolveWarning()
  // 只提示的问题不挡住运行，例如记录少于观察窗口的电芯
  const issue = found && found.blocking === false ? undefined : found
  const caution = found?.blocking === false ? found.message : undefined
  return {
    first,
    part,
    options,
    weightRun,
    asset,
    source,
    sources: sources.data ?? [],
    weights,
    devices: devices.data,
    sampled,
    transfer,
    issue,
    caution,
    loading,
    error,
    retry,
  }
}
