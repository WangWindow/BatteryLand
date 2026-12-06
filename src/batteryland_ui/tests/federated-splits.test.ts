import { describe, expect, it } from "vitest"
import { ApiError } from "../src/api/client"
import type { FederatedSplit } from "../src/api/types"
import {
  buildBody,
  emptyFederatedForm,
  type FederatedForm,
  fieldErrorsFromApi,
  generalApiMessages,
  labelRangeText,
  methodLabels,
  previewValid,
  storedPreviewBody,
  validateForm,
} from "../src/features/federated-splits/model"

const now = "2026-10-25T10:00:00Z"

const storedSplit: FederatedSplit = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "五客户端等分",
  dataset: "CALCE",
  base_split_id: "33333333-3333-4333-8333-333333333333",
  base_split_version: 2,
  content_hash: "abc",
  method: "random",
  seed: 7,
  client_count: 5,
  ratio: null,
  alpha: null,
  revision: 1,
  counts: { clients: 5, members: 20, val: 4, test: 4 },
  payload: null,
  created_at: now,
  updated_at: now,
}

function form(patch: Partial<FederatedForm> = {}): FederatedForm {
  return {
    ...emptyFederatedForm,
    name: "划分 A",
    base_split_id: "33333333-3333-4333-8333-333333333333",
    base_split_version: 1,
    ...patch,
  }
}

describe("validateForm", () => {
  it("accepts a complete random form", () => {
    expect(validateForm(form({ client_count: "4" }))).toEqual({})
  })

  it("requires a client count for random and dirichlet, within bounds", () => {
    expect(validateForm(form({ client_count: "" })).client_count).toBeTruthy()
    expect(validateForm(form({ client_count: "1" })).client_count).toBeTruthy()
    expect(validateForm(form({ client_count: "10001" })).client_count).toBeTruthy()
    expect(validateForm(form({ client_count: "2.5" })).client_count).toBeTruthy()
    expect(validateForm(form({ client_count: "2" })).client_count).toBeUndefined()
  })

  it("requires a ratio only for by_dataset_ratio", () => {
    expect(validateForm(form({ method: "by_dataset_ratio", ratio: "" })).ratio).toBeTruthy()
    expect(validateForm(form({ method: "by_dataset_ratio", ratio: "1.2" })).ratio).toBeTruthy()
    expect(validateForm(form({ method: "by_dataset_ratio", ratio: "0" })).ratio).toBeUndefined()
    expect(validateForm(form({ method: "by_dataset" })).ratio).toBeUndefined()
  })

  it("requires a positive alpha only for dirichlet", () => {
    expect(validateForm(form({ method: "dirichlet", client_count: "3", alpha: "" })).alpha).toBeTruthy()
    expect(validateForm(form({ method: "dirichlet", client_count: "3", alpha: "0" })).alpha).toBeTruthy()
    expect(validateForm(form({ method: "dirichlet", client_count: "3", alpha: "0.5" })).alpha).toBeUndefined()
    expect(validateForm(form({ method: "random" })).alpha).toBeUndefined()
  })

  it("accepts an empty seed but bounds an explicit one", () => {
    expect(validateForm(form({ seed: "" })).seed).toBeUndefined()
    expect(validateForm(form({ seed: "-1" })).seed).toBeTruthy()
    expect(validateForm(form({ seed: "4294967296" })).seed).toBeTruthy()
    expect(validateForm(form({ seed: "4294967295" })).seed).toBeUndefined()
  })

  it("gates the name only when required", () => {
    const unnamed = form({ name: "  " })
    expect(validateForm(unnamed).name).toBeTruthy()
    expect(validateForm(unnamed, { requireName: false }).name).toBeUndefined()
    expect(validateForm(form({ name: "划分 A" })).name).toBeUndefined()
  })

  it("requires a base split", () => {
    expect(validateForm(form({ base_split_id: "", base_split_version: null })).base_split).toBeTruthy()
  })

  it("lets the preview run before a name exists", () => {
    expect(previewValid(form({ name: "", client_count: "4" }))).toBe(true)
    expect(previewValid(form({ name: "", client_count: "" }))).toBe(false)
  })
})

describe("buildBody", () => {
  it("sends only the parameters the method uses", () => {
    const random = buildBody(form({ name: "", client_count: "3" }))
    expect(random).toEqual({
      name: "",
      base_split_id: "33333333-3333-4333-8333-333333333333",
      base_split_version: 1,
      method: "random",
      client_count: 3,
      ratio: null,
      alpha: null,
      seed: null,
    })

    const byDataset = buildBody(form({ method: "by_dataset", client_count: "3" }))
    expect(byDataset.client_count).toBeNull()
  })

  it("uses the typed seed, or the fallback so previews and creates match", () => {
    expect(buildBody(form({ seed: " 42 " }), 1).seed).toBe(42)
    expect(buildBody(form({ seed: "" }), 99).seed).toBe(99)
  })
})

describe("storedPreviewBody", () => {
  it("rebuilds the generation parameters of a stored split", () => {
    expect(storedPreviewBody(storedSplit)).toEqual({
      name: "五客户端等分",
      base_split_id: "33333333-3333-4333-8333-333333333333",
      base_split_version: 2,
      method: "random",
      client_count: 5,
      ratio: null,
      alpha: null,
      seed: 7,
    })
  })

  it("returns null when the base split is gone", () => {
    expect(storedPreviewBody({ ...storedSplit, base_split_id: null, base_split_version: null })).toBeNull()
  })
})

describe("api error mapping", () => {
  it("maps field paths onto form fields", () => {
    const error = new ApiError(422, "Request validation failed", [
      { path: "body.client_count", message: "must be at least 2" },
      { path: "body.base_split_version", message: "must be at least 1" },
      { path: "body.seed", message: "out of range" },
    ])
    expect(fieldErrorsFromApi(error)).toEqual({
      client_count: "must be at least 2",
      base_split: "must be at least 1",
      seed: "out of range",
    })
  })

  it("keeps model-level messages general", () => {
    const error = new ApiError(422, "Request validation failed", [
      { path: "body", message: "Value error, This method requires a client count" },
    ])
    expect(fieldErrorsFromApi(error)).toEqual({})
    expect(generalApiMessages(error)).toEqual(["Value error, This method requires a client count"])
  })

  it("ignores other error types for fields", () => {
    expect(fieldErrorsFromApi(new Error("网络错误"))).toEqual({})
    expect(generalApiMessages(new Error("网络错误"))).toEqual(["网络错误"])
    expect(generalApiMessages(null)).toEqual([])
  })
})

describe("presentation helpers", () => {
  it("labels every generation method in Chinese", () => {
    expect(Object.keys(methodLabels).sort()).toEqual(
      ["by_dataset", "by_dataset_ratio", "dirichlet", "random"].sort(),
    )
  })

  it("formats label ranges and collapses an all-empty range", () => {
    expect(labelRangeText({ minimum: 1.234, median: 2.5, maximum: 3 })).toBe("1.23 / 2.5 / 3")
    expect(labelRangeText({ minimum: null, median: null, maximum: null })).toBe("—")
  })
})
