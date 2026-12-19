import type { Scope } from "../../contracts/compute/components/catalog"
import { components, scopeLabels, scopes, taskTypes } from "../../contracts/compute/components/catalog"
import { bindingKey, type Registration } from "../../contracts/http/components"
import { modelCatalog } from "../../contracts/http/experiments"
import components_datafactory_BatteryLifeDataset_py from "../../deeplatform/components/datafactory/BatteryLifeDataset.py" with {
  type: "text",
}
import components_datafactory_BatteryLifeXQDateset_py from "../../deeplatform/components/datafactory/BatteryLifeXQDateset.py" with {
  type: "text",
}
import components_hooks_batch_log_py from "../../deeplatform/components/hooks/batch_log.py" with { type: "text" }
import components_hooks_end_py from "../../deeplatform/components/hooks/end.py" with { type: "text" }
import components_hooks_start_py from "../../deeplatform/components/hooks/start.py" with { type: "text" }
import components_hooks_teacher_forward_py from "../../deeplatform/components/hooks/teacher_forward.py" with {
  type: "text",
}
import components_loss_knowledge_py from "../../deeplatform/components/loss/knowledge.py" with { type: "text" }
import components_loss_L2SP_py from "../../deeplatform/components/loss/L2SP.py" with { type: "text" }
import components_loss_l1_py from "../../deeplatform/components/loss/l1.py" with { type: "text" }
import components_loss_mse_py from "../../deeplatform/components/loss/mse.py" with { type: "text" }
import components_metric_accuracy_py from "../../deeplatform/components/metric/accuracy.py" with { type: "text" }
import components_metric_mae_py from "../../deeplatform/components/metric/mae.py" with { type: "text" }
import components_metric_mape_py from "../../deeplatform/components/metric/mape.py" with { type: "text" }
import components_metric_mse_py from "../../deeplatform/components/metric/mse.py" with { type: "text" }
import components_metric_rmse_py from "../../deeplatform/components/metric/rmse.py" with { type: "text" }
import components_models_CPMLP_py from "../../deeplatform/components/models/CPMLP.py" with { type: "text" }
import components_models_CPTransformer_py from "../../deeplatform/components/models/CPTransformer.py" with {
  type: "text",
}
import components_models_ONNX_py from "../../deeplatform/components/models/ONNX.py" with { type: "text" }
import components_models_THCBatteryV2_6_py from "../../deeplatform/components/models/THCBatteryV2_6.py" with {
  type: "text",
}
import components_optimizers_adam_py from "../../deeplatform/components/optimizers/adam.py" with { type: "text" }
import components_others_accelerator_py from "../../deeplatform/components/others/accelerator.py" with { type: "text" }
import components_others_earlystop_py from "../../deeplatform/components/others/earlystop.py" with { type: "text" }
import components_scheduler_cosineAnnealingLRBuilder_py from "../../deeplatform/components/scheduler/cosineAnnealingLRBuilder.py" with {
  type: "text",
}
import components_scheduler_OneCycleLRBuilder_py from "../../deeplatform/components/scheduler/OneCycleLRBuilder.py" with {
  type: "text",
}
import components_uploaded_model_external_linear_py from "../../deeplatform/components/uploaded/model/external_linear.py" with {
  type: "text",
}
import components_validate_batteryLife_validate_py from "../../deeplatform/components/validate/batteryLife_validate.py" with {
  type: "text",
}
import components_validate_batteryLifeLogEolValidate_py from "../../deeplatform/components/validate/batteryLifeLogEolValidate.py" with {
  type: "text",
}
import task_batteryLife_finetune_py from "../../deeplatform/task/batteryLife_finetune.py" with { type: "text" }
import task_batteryLife_run_py from "../../deeplatform/task/batteryLife_run.py" with { type: "text" }
import task_check_onnx_py from "../../deeplatform/task/check_onnx.py" with { type: "text" }
import task_evaluate_py from "../../deeplatform/task/evaluate.py" with { type: "text" }
import task_export_onnx_py from "../../deeplatform/task/export_onnx.py" with { type: "text" }
import task_LPFT_py from "../../deeplatform/task/LPFT.py" with { type: "text" }
import task_mytask_py from "../../deeplatform/task/mytask.py" with { type: "text" }
import { fingerprint } from "../data/catalog"

/** deeplatform 的组件源码：内置组件的实现，也是组件页展示和下载的示例。 */
const sources: Record<string, string> = {
  "components.datafactory.BatteryLifeDataset": components_datafactory_BatteryLifeDataset_py,
  "components.datafactory.BatteryLifeXQDateset": components_datafactory_BatteryLifeXQDateset_py,
  "components.hooks.batch_log": components_hooks_batch_log_py,
  "components.hooks.end": components_hooks_end_py,
  "components.hooks.start": components_hooks_start_py,
  "components.hooks.teacher_forward": components_hooks_teacher_forward_py,
  "components.loss.L2SP": components_loss_L2SP_py,
  "components.loss.knowledge": components_loss_knowledge_py,
  "components.loss.l1": components_loss_l1_py,
  "components.loss.mse": components_loss_mse_py,
  "components.metric.accuracy": components_metric_accuracy_py,
  "components.metric.mae": components_metric_mae_py,
  "components.metric.mape": components_metric_mape_py,
  "components.metric.mse": components_metric_mse_py,
  "components.metric.rmse": components_metric_rmse_py,
  "components.models.CPMLP": components_models_CPMLP_py,
  "components.models.CPTransformer": components_models_CPTransformer_py,
  "components.models.ONNX": components_models_ONNX_py,
  "components.models.THCBatteryV2_6": components_models_THCBatteryV2_6_py,
  "components.optimizers.adam": components_optimizers_adam_py,
  "components.others.accelerator": components_others_accelerator_py,
  "components.others.earlystop": components_others_earlystop_py,
  "components.scheduler.OneCycleLRBuilder": components_scheduler_OneCycleLRBuilder_py,
  "components.scheduler.cosineAnnealingLRBuilder": components_scheduler_cosineAnnealingLRBuilder_py,
  "components.uploaded.model.external_linear": components_uploaded_model_external_linear_py,
  "components.validate.batteryLifeLogEolValidate": components_validate_batteryLifeLogEolValidate_py,
  "components.validate.batteryLife_validate": components_validate_batteryLife_validate_py,
  "task.LPFT": task_LPFT_py,
  "task.batteryLife_finetune": task_batteryLife_finetune_py,
  "task.batteryLife_run": task_batteryLife_run_py,
  "task.check_onnx": task_check_onnx_py,
  "task.evaluate": task_evaluate_py,
  "task.export_onnx": task_export_onnx_py,
  "task.mytask": task_mytask_py,
}

function description(scope: Scope, type: string) {
  if (scope === "task") return taskTypes[type] ?? type
  if (scope === "model") return modelCatalog[type]?.description ?? type
  return `${scopeLabels[scope]} · ${type}`
}

export function sha(source: string) {
  return new Bun.CryptoHasher("sha256").update(source).digest("hex")
}

export const builtinSources = new Map<string, string>()
export const builtins: Registration[] = scopes.flatMap((scope) =>
  components[scope].map(({ type, module, params, required }) => {
    const source = sources[module] ?? ""
    const digest = sha(source)
    builtinSources.set(bindingKey(scope, type), source)
    return {
      scope,
      type,
      parameters: params.map((name) => ({ name, required: required.includes(name) })),
      digest,
      key: fingerprint([scope, type, digest]),
      filename: `${module.split(".").at(-1)}.py`,
      origin: "builtin" as const,
      symbol: type,
      state: "enabled" as const,
      updatedAt: null,
      summary: description(scope, type),
    }
  }),
)
