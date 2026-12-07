import type { Component } from "../api/types"
import { isRecord, nodeify, parseYamlDocument, serializeYaml } from "./config-document"
import { enabledComponents } from "./task-support"

export type FineTuneVariant = "standard" | "knowledge" | "l2sp"

export const fineTuneVariantOptions: Array<{ value: FineTuneVariant; label: string }> = [
  { value: "standard", label: "标准" },
  { value: "knowledge", label: "知识蒸馏" },
  { value: "l2sp", label: "L2SP" },
]

const teacherHookName = "teacher_capture"

function componentType(components: Component[], scope: string, preferred: string): string {
  return (
    enabledComponents(components).find(
      (item) => item.scope === scope && item.type.toLowerCase() === preferred.toLowerCase(),
    )?.type ?? preferred
  )
}

function teacherHook(value: unknown): boolean {
  return isRecord(value) && typeof value.type === "string" && value.type.toLowerCase() === "teacher_capture"
}

function hooksWithoutTeacher(hook: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(hook)) {
    return hook.filter((item): item is Record<string, unknown> => isRecord(item) && !teacherHook(item))
  }
  if (isRecord(hook) && !teacherHook(hook)) return [hook]
  return []
}

/**
 * Which variant a draft uses. The loss is authoritative because it is what the
 * task executes; a teacher hook without a matching loss is still treated as
 * knowledge distillation so the selection does not flip silently.
 */
export function fineTuneVariant(config: unknown): FineTuneVariant {
  if (!isRecord(config)) return "standard"
  const loss = config.loss
  if (isRecord(loss) && typeof loss.type === "string") {
    const type = loss.type.toLowerCase()
    if (type === "kdregularization") return "knowledge"
    if (type === "l2sp") return "l2sp"
  }
  const hook = config.hook
  const hasTeacher = Array.isArray(hook) ? hook.some(teacherHook) : teacherHook(hook)
  return hasTeacher ? "knowledge" : "standard"
}

/**
 * Switch a fine-tune draft between the standard, knowledge-distillation and
 * L2SP presets. Only the teacher hook and the loss are touched; every other
 * section keeps the values the user already chose. The bound checkpoint is the
 * teacher, and the platform fills `mate.pretrain_path` on submission.
 */
export function applyFineTuneVariant(
  text: string,
  variant: FineTuneVariant,
  components: Component[],
): string {
  const parsed = parseYamlDocument(text)
  if (parsed.error) return text
  const document = parsed.document

  if (variant === "knowledge") {
    const hook = hooksWithoutTeacher(parsed.value.hook)
    hook.push({
      type: componentType(components, "hook", teacherHookName),
      name: teacherHookName,
      params: {
        model: "@model",
        pretrain_path: "@pretrain_path",
        feature_layers: ["inter_MLP"],
      },
    })
    document.set("hook", nodeify(document, hook))
    document.set("loss", {
      type: componentType(components, "loss", "KDRegularization"),
      params: { teacher_capture: `@${teacherHookName}`, model: "@model", lambda_kd: 0.1 },
    })
  } else {
    const hook = hooksWithoutTeacher(parsed.value.hook)
    if (hook.length > 0) document.set("hook", nodeify(document, hook))
    else document.delete("hook")
    if (variant === "l2sp") {
      document.set("loss", {
        type: componentType(components, "loss", "L2SP"),
        params: { pretrain_path: "@pretrain_path", model: "@model", lambda_sp: 0.1 },
      })
    } else {
      document.set("loss", { type: componentType(components, "loss", "mse") })
    }
  }
  return serializeYaml(document)
}
