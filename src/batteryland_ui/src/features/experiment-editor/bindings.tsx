import { TriangleAlert, X } from "lucide-react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { Badge } from "../../components/ui/badge"
import { Button } from "../../components/ui/button"
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field"
import { Input } from "../../components/ui/input"
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select"
import { fieldDescription, strategyDescription, strategyLabel } from "../../lib/federated"
import type { FineTuneVariant } from "../../lib/fine-tune"
import { fineTuneVariantOptions } from "../../lib/fine-tune"
import { cn } from "../../lib/utils"
import type { EditorController } from "./use-experiment-editor"

/**
 * The platform bindings of an experiment: name, task (type, presets, federated
 * parameters, checkpoint) and the dataset reference.  They appear inside the
 * unified outline in structured view and above the YAML editor in YAML view.
 */

function SectionHeading({
  title,
  capability,
}: {
  title: string
  capability?: EditorController["capability"]
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {capability && (
        <>
          <Badge variant="outline" className={capabilityClass(capability.tone)}>
            {capability.badge}
          </Badge>
          {(capability.summary || capability.note) && (
            <p className="min-w-0 text-xs text-muted-foreground">
              {capability.summary}
              {capability.summary && capability.note && " · "}
              {capability.note}
            </p>
          )}
        </>
      )}
    </div>
  )
}

function capabilityClass(tone: string): string | undefined {
  return tone === "success"
    ? "border-success/30 bg-success/10 text-success"
    : tone === "warning"
      ? "border-warning/30 bg-warning/10 text-warning"
      : undefined
}

const problemRing = "rounded-md bg-destructive/5 ring-2 ring-destructive/30"

export function NameSection({ editor }: { editor: EditorController }) {
  return (
    <div>
      <SectionHeading title="基本信息" />
      <Field>
        <FieldLabel htmlFor="experiment-name">实验名称</FieldLabel>
        <Input
          id="experiment-name"
          aria-label="实验名称"
          aria-required="true"
          maxLength={200}
          value={editor.name}
          onChange={(event) => editor.setName(event.target.value)}
          placeholder="例如：CALCE 模型对比"
        />
      </Field>
    </div>
  )
}

export function TaskSection({ editor }: { editor: EditorController }) {
  return (
    <div>
      <SectionHeading title="任务" capability={editor.capability} />
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Field>
          <FieldLabel htmlFor="experiment-task">任务类型</FieldLabel>
          <NativeSelect
            id="experiment-task"
            aria-label="任务类型"
            className="w-full"
            value={editor.selectedTaskToken}
            onChange={(event) => editor.requestTaskType(event.target.value)}
          >
            {editor.options.map((option) => (
              <NativeSelectOption key={option.token} value={option.token}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {editor.fineTuning && (
          <Field>
            <FieldLabel htmlFor="experiment-finetune-mode">微调方式</FieldLabel>
            <NativeSelect
              id="experiment-finetune-mode"
              aria-label="微调方式"
              className="w-full"
              disabled={editor.fineTuneDisabled}
              title={editor.fineTuneDisabled ? "请先选择数据集生成配置" : undefined}
              value={editor.variant}
              onChange={(event) => editor.changeFineTuneMode(event.target.value as FineTuneVariant)}
            >
              {fineTuneVariantOptions.map((option) => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {editor.variant !== "standard" && <FieldDescription>教师为「源模型」所选权重。</FieldDescription>}
          </Field>
        )}
        {editor.federated && (
          <>
            <Field
              data-editor-target="strategy"
              className={cn(editor.problemTargets.has("strategy") && problemRing)}
            >
              <FieldLabel htmlFor="experiment-federated-strategy">算法</FieldLabel>
              <NativeSelect
                id="experiment-federated-strategy"
                aria-label="算法"
                aria-invalid={editor.problemTargets.has("strategy") || undefined}
                className="w-full"
                value={editor.federatedForm.strategy}
                onChange={(event) => editor.updateFederated({ strategy: event.target.value, parameters: {} })}
              >
                <NativeSelectOption value="">选择算法</NativeSelectOption>
                {editor.strategies.map((item) => (
                  <NativeSelectOption key={item.name} value={item.name}>
                    {strategyLabel(item.name)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>
                {strategyDescription(editor.federatedForm.strategy, editor.selectedStrategy) ??
                  "算法由训练插件提供。"}
              </FieldDescription>
            </Field>
            {editor.parameterFields.map((field) => (
              <Field
                key={field.name}
                data-editor-target="strategyParams"
                className={cn(editor.problemTargets.has("strategyParams") && problemRing)}
              >
                <FieldLabel htmlFor={`experiment-federated-${field.name}`}>
                  {field.name}
                  {field.required ? "" : "（可选）"}
                </FieldLabel>
                <Input
                  id={`experiment-federated-${field.name}`}
                  aria-label={`参数 ${field.name}`}
                  aria-invalid={editor.problemTargets.has("strategyParams") || undefined}
                  inputMode={field.kind === "number" || field.kind === "integer" ? "decimal" : undefined}
                  value={editor.federatedForm.parameters[field.name] ?? ""}
                  onChange={(event) =>
                    editor.updateFederated({
                      parameters: {
                        ...editor.federatedForm.parameters,
                        [field.name]: event.target.value,
                      },
                    })
                  }
                />
                <FieldDescription>
                  {fieldDescription(editor.federatedForm.strategy, field) ?? "算法参数。"}
                </FieldDescription>
              </Field>
            ))}
            <Field
              data-editor-target="rounds"
              className={cn((editor.roundsInvalid || editor.problemTargets.has("rounds")) && problemRing)}
            >
              <FieldLabel htmlFor="experiment-federated-rounds">轮数</FieldLabel>
              <Input
                id="experiment-federated-rounds"
                aria-label="轮数"
                aria-invalid={editor.roundsInvalid || editor.problemTargets.has("rounds") || undefined}
                inputMode="numeric"
                value={editor.federatedForm.rounds}
                onChange={(event) => editor.updateFederated({ rounds: event.target.value })}
              />
              <FieldDescription>所有客户端训练一次并聚合一次记为一轮。</FieldDescription>
              {editor.roundsInvalid && (
                <FieldDescription className="text-destructive">轮数需要是正整数，例如 10。</FieldDescription>
              )}
            </Field>
            <Field
              data-editor-target="localEpochs"
              className={cn(
                (editor.localEpochsInvalid || editor.problemTargets.has("localEpochs")) && problemRing,
              )}
            >
              <FieldLabel htmlFor="experiment-federated-local-epochs">本地轮数</FieldLabel>
              <Input
                id="experiment-federated-local-epochs"
                aria-label="本地轮数"
                aria-invalid={
                  editor.localEpochsInvalid || editor.problemTargets.has("localEpochs") || undefined
                }
                inputMode="numeric"
                value={editor.federatedForm.localEpochs}
                onChange={(event) => editor.updateFederated({ localEpochs: event.target.value })}
              />
              <FieldDescription>每个客户端在每轮中本地训练的遍数。</FieldDescription>
              {editor.localEpochsInvalid && (
                <FieldDescription className="text-destructive">
                  本地轮数需要是正整数，例如 1。
                </FieldDescription>
              )}
            </Field>
          </>
        )}
        {(editor.checkpointRequired || editor.federated) && (
          <Field
            className={cn(editor.problemTargets.has("checkpoint") && problemRing)}
            data-editor-target="checkpoint"
          >
            <FieldLabel htmlFor="experiment-checkpoint">
              {editor.federated ? "初始权重" : "源模型"}
            </FieldLabel>
            <div className="flex items-center gap-1">
              <Button
                id="experiment-checkpoint"
                type="button"
                variant="outline"
                aria-haspopup="dialog"
                aria-invalid={editor.problemTargets.has("checkpoint") || undefined}
                aria-label={editor.checkpoint ? `源模型：${editor.checkpoint.name}，更换` : "选择源模型"}
                className="h-8 min-w-0 flex-1 justify-start px-2.5 font-normal"
                onClick={() => editor.setPickerOpen(true)}
              >
                <span className={cn("truncate", !editor.checkpoint && "text-muted-foreground")}>
                  {editor.checkpoint
                    ? `${editor.checkpoint.name} · ${editor.checkpoint.model.type ?? editor.checkpoint.component?.type ?? "权重"}`
                    : editor.checkpointId
                      ? editor.checkpointError
                        ? "所选权重不可用"
                        : "正在读取所选权重…"
                      : "选择权重"}
                </span>
              </Button>
              {editor.checkpointId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="清除源模型"
                  onClick={editor.clearCheckpoint}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
            </div>
            <FieldDescription>
              {editor.checkpoint
                ? editor.federated
                  ? "已绑定初始权重；第一轮从这份权重开始。"
                  : editor.evaluating
                    ? "评估只使用所选数据集的测试集。"
                    : "已绑定权重；模型可在「模型」里修改。"
                : editor.checkpointError
                  ? "所选权重已不存在，请重新选择。"
                  : editor.federated
                    ? "可选；不绑定则从随机初始化开始。"
                    : editor.evaluating
                      ? "必选；评估只使用所选数据集的测试集。"
                      : "必选；微调从这份权重开始训练。"}
            </FieldDescription>
          </Field>
        )}
        {editor.queries.tasksQuery.error && (
          <Alert variant="destructive" className="sm:col-span-2">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span>任务类型列表加载失败，已使用标准任务。</span>
              <Button variant="outline" size="sm" onClick={() => editor.queries.tasksQuery.refetch()}>
                重试
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </div>
    </div>
  )
}

export function DataSection({ editor }: { editor: EditorController }) {
  return (
    <div>
      <SectionHeading title="数据源" />
      {editor.federated ? (
        <div className="grid gap-4">
          <Field data-editor-target="federatedSplit">
            <FieldLabel htmlFor="experiment-federated-split">联邦划分</FieldLabel>
            <NativeSelect
              id="experiment-federated-split"
              aria-label="联邦划分"
              aria-required="true"
              aria-invalid={editor.problemTargets.has("federatedSplit") || undefined}
              className={cn(
                "w-full",
                editor.problemTargets.has("federatedSplit") &&
                  "border-destructive ring-2 ring-destructive/30",
              )}
              disabled={editor.queries.federatedQuery.isPending}
              value={editor.federatedSplitId}
              onChange={(event) => editor.changeFederatedSplit(event.target.value)}
            >
              <NativeSelectOption value="">选择已保存的联邦划分</NativeSelectOption>
              {editor.federatedOptions.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.name} · {item.dataset} · {item.counts.clients} 个客户端
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>
              {editor.selectedFederatedSplit
                ? `数据集 ${editor.selectedFederatedSplit.dataset} · 训练成员 ${editor.selectedFederatedSplit.counts.members.toLocaleString()} · 验证 ${editor.selectedFederatedSplit.counts.val} · 测试 ${editor.selectedFederatedSplit.counts.test}`
                : "训练成员分给多个客户端，验证集和测试集共用。"}
            </FieldDescription>
          </Field>
          {editor.queries.federatedQuery.error && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>联邦划分列表加载失败。</span>
                <Button variant="outline" size="sm" onClick={() => editor.queries.federatedQuery.refetch()}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {editor.queries.federatedFallback.error && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>当前联邦划分读取失败。</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => editor.queries.federatedFallback.refetch()}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {!editor.federatedOptions.length && editor.queries.federatedQuery.isSuccess && (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>需要先建立一个联邦划分。</span>
                <Button asChild variant="outline" size="sm">
                  <Link to="/data/federated?create=1">前往创建</Link>
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </div>
      ) : (
        <div className="grid gap-4">
          <Field data-editor-target="dataset">
            <FieldLabel htmlFor="experiment-split">数据集</FieldLabel>
            <NativeSelect
              id="experiment-split"
              aria-label="数据集"
              aria-required="true"
              aria-invalid={editor.problemTargets.has("dataset") || undefined}
              className={cn(
                "w-full",
                editor.problemTargets.has("dataset") && "border-destructive ring-2 ring-destructive/30",
              )}
              disabled={editor.queries.splitsQuery.isPending}
              value={editor.splitId}
              onChange={(event) => editor.changeSplit(event.target.value)}
            >
              <NativeSelectOption value="">选择已保存的数据集</NativeSelectOption>
              {editor.splitOptions.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.name} · v{item.version} ·{" "}
                  {Object.values(item.counts ?? {})
                    .reduce((sum, value) => sum + value, 0)
                    .toLocaleString()}{" "}
                  个电池
                  {!item.execution_ready ? " · 未就绪" : ""}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>
              {editor.selectedSplit
                ? `训练 ${editor.selectedSplit.counts.train ?? 0} · 验证 ${editor.selectedSplit.counts.val ?? 0} · 测试 ${
                    editor.selectedSplit.counts.test ?? 0
                  }`
                : "用于校验和运行的数据集划分；下方的数据处理参数会跟随它生成。"}
            </FieldDescription>
          </Field>
          {editor.queries.splitsQuery.error && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>数据集列表加载失败。</span>
                <Button variant="outline" size="sm" onClick={() => editor.queries.splitsQuery.refetch()}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {editor.queries.splitFallback.error && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>当前数据集读取失败。</span>
                <Button variant="outline" size="sm" onClick={() => editor.queries.splitFallback.refetch()}>
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {editor.selectedSplit && editor.selectedSplit.execution_ready === false && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>该数据集尚未就绪，不能用于新实验。请先修正数据集划分。</AlertDescription>
            </Alert>
          )}
          {!editor.splitOptions.length && editor.queries.splitsQuery.isSuccess && (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>需要先保存一个可运行的数据集。</span>
                <Button asChild variant="outline" size="sm">
                  <Link to="/data?view=datasets&create=1">前往创建</Link>
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </div>
  )
}
