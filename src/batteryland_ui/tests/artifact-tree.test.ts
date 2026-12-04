import { describe, expect, it } from "vitest"
import type { Artifact } from "../src/api/types"
import { groupArtifacts, isTextPreviewable } from "../src/lib/artifact-tree"

function artifact(id: string, name: string, path: string | null, kind: string, size: number): Artifact {
  return {
    id,
    experiment_id: "experiment-a",
    component_id: null,
    origin: "deeplatform_process",
    kind,
    name,
    sha256: null,
    size,
    availability: "available",
    is_directory: false,
    created_at: "2026-10-26T03:00:00Z",
    path,
  }
}

describe("artifact tree grouping", () => {
  const firstRun = "experiment-a_20261026_030000_123456_100"
  const secondRun = "experiment-a_20261027_040000_654321_200"

  it("makes one top-level node per run and nests folders below it", () => {
    const groups = groupArtifacts([
      artifact("config", "config.yaml", `runs/${firstRun}/config.yaml`, "config", 100),
      artifact(
        "weights",
        "model.safetensors",
        `runs/${firstRun}/checkpoint/model.safetensors`,
        "checkpoint",
        8_000,
      ),
      artifact("scalers", "label_scaler", `runs/${firstRun}/checkpoint/label_scaler`, "checkpoint", 50),
      artifact("result", "best_result.json", `runs/${secondRun}/best_result.json`, "result", 60),
    ])

    expect(groups).toHaveLength(2)
    expect(groups.map((group) => group.runId)).toEqual([secondRun, firstRun])
    expect(groups.map((group) => group.label)).toEqual(["2026年10月27日 04:00", "2026年10月26日 03:00"])
    expect(groups[1]?.fileCount).toBe(3)
    expect(groups[1]?.hasWeights).toBe(true)
    expect(groups[0]?.hasWeights).toBe(false)

    const checkpoint = groups[1]?.nodes.find((node) => node.type === "folder" && node.name === "checkpoint")
    expect(checkpoint).toBeDefined()
    if (checkpoint?.type !== "folder") throw new Error("checkpoint folder is missing")
    expect(checkpoint.fileCount).toBe(2)
    expect(checkpoint.totalSize).toBe(8_050)
    expect(
      checkpoint.children.map((node) => (node.type === "file" ? node.artifact.name : node.name)),
    ).toEqual(["label_scaler", "model.safetensors"])
    expect(groups[0]?.nodes.map((node) => (node.type === "file" ? node.artifact.name : node.name))).toEqual([
      "best_result.json",
    ])
  })

  it("collects artifacts without a run path under 其他产物", () => {
    const groups = groupArtifacts([artifact("legacy", "legacy.log", null, "file", 10)])

    expect(groups).toHaveLength(1)
    expect(groups[0]?.runId).toBeNull()
    expect(groups[0]?.label).toBe("其他产物")
    expect(groups[0]?.nodes).toEqual([{ type: "file", artifact: expect.objectContaining({ id: "legacy" }) }])
  })

  it("previews text files but not model weights", () => {
    expect(isTextPreviewable("metrics.jsonl")).toBe(true)
    expect(isTextPreviewable("config.yaml")).toBe(true)
    expect(isTextPreviewable("model.safetensors")).toBe(false)
    expect(isTextPreviewable("label_scaler")).toBe(false)
  })
})
