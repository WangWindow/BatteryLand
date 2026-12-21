import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { type ModelAsset, modelSource } from "../../../contracts/http/models"
import type { SourceModel } from "../../../contracts/http/transfer"
import { compareNames, dateTime, inputShape } from "../../ui/format"
import { modelStates, modelsQuery, weightKey, weightsQuery } from "./queries"

export interface ModelGroup {
  id: string
  name: string
  createdAt: number
  run?: SourceModel
  assets: ModelAsset[]
}

export function assetLabel(asset: ModelAsset) {
  const prefix = asset.sourceName && `${asset.sourceName} · `
  const name =
    prefix && asset.displayName.startsWith(prefix) ? asset.displayName.slice(prefix.length) : asset.displayName
  const precision = asset.precision?.toUpperCase()
  return precision && !name.endsWith(precision) ? `${name} · ${precision}` : name
}

function groupModels(weights: SourceModel[], assets: ModelAsset[]) {
  const groups = new Map<string, ModelGroup>()
  for (const run of weights) {
    const id = weightKey(run.id)
    groups.set(id, { id, name: run.name, createdAt: run.createdAt, run, assets: [] })
  }
  // A checkpoint can be unavailable after an upgrade. Keep its exports together and preserve standalone imports.
  for (const asset of assets) {
    const source = modelSource(asset)
    const id = source ? weightKey(source) : asset.id
    const group = groups.get(id)
    if (group) group.assets.push(asset)
    else
      groups.set(id, { id, name: asset.sourceName || asset.displayName, createdAt: asset.createdAt, assets: [asset] })
  }
  return Array.from(groups.values()).sort(
    (a, b) => Number(!a.run) - Number(!b.run) || compareNames(a.name, b.name) || b.createdAt - a.createdAt,
  )
}

export function groupDetail({ assets, createdAt }: ModelGroup) {
  const exports = assets.length ? `ONNX × ${assets.length}` : undefined
  return [exports, dateTime(createdAt).slice(5)].filter(Boolean).join(" · ")
}

export function groupSearch({ run, assets }: ModelGroup) {
  return [
    run?.config.model,
    run && inputShape(run.config),
    ...assets.map((a) => `${assetLabel(a)} · ${modelStates[a.state]}`),
  ]
    .filter(Boolean)
    .join("\n")
}

export function useModelLibrary(enabled = true) {
  const weights = useQuery({ ...weightsQuery, enabled })
  const models = useQuery({ ...modelsQuery, enabled })
  const groups = useMemo(() => groupModels(weights.data ?? [], models.data ?? []), [weights.data, models.data])
  return { weights, models, groups, loading: weights.isLoading || models.isLoading }
}

export function selectedGroup(groups: ModelGroup[], id: string) {
  if (!id || id === weightKey("")) return groups[0]
  if (id === "onnx") return groups.find((group) => group.assets.length) ?? groups[0]
  return groups.find((group) => group.id === id || group.assets.some((asset) => asset.id === id))
}
