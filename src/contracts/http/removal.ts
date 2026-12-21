export interface Reference {
  kind: "experiment" | "run" | "model" | "weight" | "analysis"
  id: string
  name: string
  at?: number | null
}

export interface Removal {
  key: string
  revision?: number
  name: string
  effects: string[]
  blocked: Reference[]
  archived: Reference[]
}
