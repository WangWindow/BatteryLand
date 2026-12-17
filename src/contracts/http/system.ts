export interface LogEntry {
  id: string
  at: number
  level: "info" | "warn" | "error"
  scope: "system" | "library"
  message: string
}

export interface ApiError {
  message: string
}
