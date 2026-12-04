import { categories } from "./format"

export const configTitles: Record<string, string> = {
  mate: "运行设置",
  task: "任务",
  ...categories,
}

export const configMateFields = ["seed", "epochs", "lr", "experiment", "device"]
