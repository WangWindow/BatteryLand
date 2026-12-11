import { EditorView } from "@codemirror/view"
import { AlertCircle, CheckCircle2, CircleHelp, FileCode2, Plus } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { FederatedSplit, Split } from "../../api/types"
import { Alert, AlertDescription } from "../../components/ui/alert"
import { Badge } from "../../components/ui/badge"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { nodeify, parseYamlDocument, serializeYaml } from "../../lib/config-document"
import { strategyDescription } from "../../lib/federated"
import { fineTuneVariantOptions } from "../../lib/fine-tune"
import { isRecord } from "../../lib/record"
import { taskLabel } from "../../lib/task-support"
import {
  type CompletionCatalog,
  type CompletionOption,
  matchCompletion,
  parameterInfoAt,
} from "./completion-items"
import { configDiagnostics } from "./config-lint"
import { EditorFooter } from "./editor-footer"
import type { EditorController } from "./use-experiment-editor"
import { yamlCompletionRangeAt, yamlOutline, yamlPathAt, yamlPathPosition } from "./yaml-context"
import { YamlPane } from "./yaml-pane"

type Props = {
  editor: EditorController
  cursorPosition: number
  onCursorChange: (position: number) => void
}

export function YamlWorkspace({ editor, cursorPosition, onCursorChange }: Props) {
  const viewRef = useRef<EditorView | null>(null)
  const [completionSearch, setCompletionSearch] = useState("")
  const [splitSearch, setSplitSearch] = useState("")
  const [federatedSearch, setFederatedSearch] = useState("")
  const metadata = editor.metadata
  const catalog = useMemo<CompletionCatalog>(
    () => ({
      components: editor.components,
      tasks: editor.tasks,
      datasetNames: editor.datasetNames,
      splits: editor.splitOptions.map((item) => ({ id: item.id, version: item.version, name: item.name })),
      federatedSplits: editor.federatedOptions.map((item) => ({ id: item.id, name: item.name })),
      devices: editor.devices,
    }),
    [
      editor.components,
      editor.tasks,
      editor.datasetNames,
      editor.splitOptions,
      editor.federatedOptions,
      editor.devices,
    ],
  )
  const path = useMemo(
    () => yamlPathAt(editor.configText, cursorPosition),
    [editor.configText, cursorPosition],
  )
  const pathText = path.join(".")
  const outline = useMemo(() => yamlOutline(editor.configText), [editor.configText])
  const completion = useMemo(
    () => matchCompletion(editor.configText.slice(0, cursorPosition), catalog),
    [editor.configText, cursorPosition, catalog],
  )
  const diagnostics = useMemo(
    () => configDiagnostics(editor.configText, { components: editor.components, tasks: editor.tasks }),
    [editor.configText, editor.components, editor.tasks],
  )
  const localErrorCount = diagnostics.filter((item) => item.severity === "error").length
  const parameterInfo = useMemo(
    () => parameterInfoAt(editor.configText, cursorPosition, editor.components),
    [editor.configText, cursorPosition, editor.components],
  )
  const strategies = editor.strategies
  const selectedStrategyName = editor.selectedStrategy?.name ?? ""
  const splitChoices = editor.splitOptions
  const federatedChoices = editor.federatedOptions
  const filteredCompletionOptions = (completion?.options ?? []).filter((option) => {
    const term = completionSearch.trim().toLocaleLowerCase()
    return (
      !term ||
      option.label.toLocaleLowerCase().includes(term) ||
      option.detail?.toLocaleLowerCase().includes(term)
    )
  })
  const filteredSplitChoices = splitChoices.filter((split) => {
    const term = splitSearch.trim().toLocaleLowerCase()
    return (
      !term ||
      split.name.toLocaleLowerCase().includes(term) ||
      split.id.toLocaleLowerCase().includes(term) ||
      String(split.version).includes(term)
    )
  })
  const filteredFederatedChoices = federatedChoices.filter((split) => {
    const term = federatedSearch.trim().toLocaleLowerCase()
    return (
      !term ||
      split.name.toLocaleLowerCase().includes(term) ||
      split.dataset.toLocaleLowerCase().includes(term) ||
      split.id.toLocaleLowerCase().includes(term)
    )
  })
  const selectableStrategies =
    editor.federated &&
    (pathText === "task.params.strategy" ||
      pathText === "task.params.strategy.name" ||
      pathText === "task.params")
      ? strategies
      : []
  const showSplitChoices =
    !editor.federated &&
    (!metadata.split || path[0] === "batteryland" || pathText.startsWith("batteryland.split"))
  const showFederatedChoices =
    (editor.federated || Boolean(metadata.federatedSplit)) &&
    (!metadata.federatedSplit ||
      path[0] === "batteryland" ||
      pathText.startsWith("batteryland.federated_split"))

  useEffect(() => {
    const request = editor.revealRequest
    if (!request || !viewRef.current) return
    const targetPath =
      request.target === "dataset" || request.target === "split"
        ? ["batteryland", "split"]
        : request.target === "federatedSplit"
          ? ["batteryland", "federated_split"]
          : request.target === "checkpoint"
            ? ["batteryland", "checkpoint"]
            : request.target === "rounds"
              ? ["task", "params", "rounds"]
              : request.target === "localEpochs"
                ? ["task", "params", "local_epochs"]
                : request.target === "strategy"
                  ? ["task", "params", "strategy"]
                  : request.target === "strategyParams"
                    ? ["task", "params", "strategy", "parameters"]
                    : [request.section]
    const position = yamlPathPosition(editor.configText, targetPath) ?? editor.configText.length
    viewRef.current.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "center" }),
    })
    viewRef.current.focus()
    onCursorChange(position)
  }, [editor.revealRequest, editor.configText, onCursorChange])

  function insertOption(option: CompletionOption) {
    const view = viewRef.current
    if (!view) return
    const position = view.state.selection.main.head
    const match = matchCompletion(view.state.doc.sliceString(0, position), catalog)
    if (!match) return
    const { from, to } = yamlCompletionRangeAt(
      view.state.doc.toString(),
      position,
      match.prefixLength,
      option.kind === "key" || option.kind === "scope" || option.kind === "param",
    )
    view.dispatch({
      changes: { from, to, insert: option.label },
      selection: { anchor: from + option.label.length },
    })
    view.focus()
  }

  function chooseCompletionOption(option: CompletionOption) {
    if (option.kind === "task") editor.requestTaskTemplate(option.label)
    else insertOption(option)
  }

  function jumpTo(position: number) {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "center" }),
    })
    view.focus()
    onCursorChange(position)
  }

  function selectSplit(split: Split) {
    editor.changeSplit(split.id)
  }

  function selectFederatedSplit(split: FederatedSplit) {
    editor.changeFederatedSplit(split.id)
  }

  function insertTaskStrategy(name: string) {
    const parsed = parseYamlDocument(editor.configText)
    if (parsed.error || !isRecord(parsed.value)) return
    const task = isRecord(parsed.value.task) ? parsed.value.task : {}
    const params = isRecord(task.params) ? task.params : {}
    const previous = isRecord(params.strategy) ? params.strategy : {}
    const strategy = {
      name,
      parameters: previous.name === name && isRecord(previous.parameters) ? previous.parameters : {},
    }
    parsed.document.setIn(["task", "params"], nodeify(parsed.document, { ...params, strategy }))
    editor.updateConfig(serializeYaml(parsed.document))
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)]">
      <section className="min-w-0" aria-label="实验 YAML">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <FileCode2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h2 className="text-sm font-semibold">配置 YAML</h2>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {editor.dirty ? "未保存修改" : "YAML 是唯一配置来源"}
            </span>
          </div>
          <Badge variant="outline">
            {diagnostics.length ? `${diagnostics.length} 条检查提示` : "规则检查正常"}
          </Badge>
        </div>
        <YamlPane
          value={editor.configText}
          onChange={editor.updateConfig}
          components={editor.components}
          tasks={editor.tasks}
          datasetNames={editor.datasetNames}
          splits={editor.splitOptions}
          federatedSplits={editor.federatedOptions}
          devices={editor.devices}
          height="min(72vh, 760px)"
          minHeight="420px"
          ariaLabel="YAML 配置编辑器"
          onCursorChange={onCursorChange}
          onViewReady={(view) => {
            viewRef.current = view
          }}
        />
        <EditorFooter editor={editor} localErrors={localErrorCount} />
      </section>

      <aside
        className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-3 lg:max-h-[min(72vh,760px)] lg:overflow-y-auto"
        aria-label="YAML 提示和检查"
      >
        <section className="border-b border-border pb-3" aria-label="配置大纲">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold">配置大纲</h3>
            <span className="text-[11px] text-muted-foreground">
              {outline.length ? `${outline.length} 项` : "—"}
            </span>
          </div>
          {outline.length ? (
            <nav aria-label="YAML 配置大纲" className="max-h-48 overflow-y-auto">
              <ul className="flex flex-col gap-0.5">
                {outline.map((item) => {
                  const active =
                    pathText === item.path.join(".") || (item.depth === 0 && path[0] === item.key)
                  return (
                    <li key={item.path.join(".")}>
                      <button
                        type="button"
                        aria-current={active ? "location" : undefined}
                        className={`w-full rounded px-2 py-1 text-left text-xs transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none ${
                          item.depth === 1 ? "pl-5 text-muted-foreground" : "font-medium"
                        } ${active ? "bg-accent text-accent-foreground" : ""}`}
                        onClick={() => {
                          const position = yamlPathPosition(editor.configText, item.path)
                          if (position !== null) jumpTo(position)
                        }}
                      >
                        {item.key}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </nav>
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {editor.configText.trim()
                ? "YAML 暂不可解析；修正后会显示可定位的配置项。"
                : "输入 YAML 后，这里会显示可定位的配置项。"}
            </p>
          )}
        </section>
        <div className="flex items-start gap-2">
          <CircleHelp className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">当前位置提示</h2>
            <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
              {pathText || "点击 YAML 中的字段"}
            </p>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {parameterInfo?.info ?? fieldHelp(pathText, metadata.checkpoint, editor)}
        </p>

        {editor.capability && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Badge
              variant="outline"
              className={
                editor.capability.tone === "warning"
                  ? "border-warning/30 bg-warning/10 text-warning"
                  : editor.capability.tone === "success"
                    ? "border-success/30 bg-success/10 text-success"
                    : undefined
              }
            >
              {editor.capability.badge}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {taskLabel(editor.currentTaskType)}
              {editor.capability.summary ? ` · ${editor.capability.summary}` : ""}
            </span>
          </div>
        )}

        {completion?.options.length ? (
          <div className="border-t border-border pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold">此处可选</h3>
              <span className="text-[11px] text-muted-foreground">
                {filteredCompletionOptions.length === completion.options.length
                  ? `共 ${completion.options.length} 项`
                  : `显示 ${filteredCompletionOptions.length} / ${completion.options.length} 项`}
              </span>
            </div>
            <Input
              type="search"
              aria-label="搜索此处候选项"
              placeholder="搜索候选项…"
              value={completionSearch}
              onChange={(event) => setCompletionSearch(event.target.value)}
              className="mb-2 h-8 text-xs"
            />
            <div className="flex max-h-52 flex-col gap-1 overflow-y-auto">
              {filteredCompletionOptions.map((option) => (
                <button
                  type="button"
                  key={`${option.kind}:${option.label}`}
                  className="flex min-w-0 items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  title={option.detail}
                  onClick={() => chooseCompletionOption(option)}
                >
                  <code className="min-w-0 break-all font-mono">{option.label}</code>
                  {option.detail && (
                    <span className="shrink-0 text-right text-muted-foreground">{option.detail}</span>
                  )}
                </button>
              ))}
              {filteredCompletionOptions.length === 0 && (
                <p className="px-2 py-1 text-xs text-muted-foreground">没有匹配的候选项。</p>
              )}
            </div>
          </div>
        ) : null}

        {selectableStrategies.length > 0 && (
          <OptionGroup title="联邦算法">
            {selectableStrategies.map((strategy) => (
              <OptionButton
                key={strategy.name}
                pressed={strategy.name === selectedStrategyName}
                onClick={() => insertTaskStrategy(strategy.name)}
                title={strategyDescription(strategy.name, strategy) ?? undefined}
              >
                {strategy.name}
              </OptionButton>
            ))}
          </OptionGroup>
        )}

        {editor.taskTemplateNeeded && (
          <OptionGroup title="任务结构">
            <p className="text-xs text-muted-foreground">
              任务类型已改变。模板会保留实验信息、数据绑定和模型的配置值，但会重新排版 YAML。
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(editor.yamlError)}
              onClick={() => editor.requestTaskTemplate(editor.currentTaskType, editor.baselineTaskType)}
            >
              按当前任务生成模板
            </Button>
          </OptionGroup>
        )}

        {editor.fineTuning && ["task", "loss", "hook"].includes(path[0] ?? "") && (
          <OptionGroup title="微调配置模板" hint="只更新教师钩子和损失函数；其他配置值保留。">
            {fineTuneVariantOptions.map((option) => (
              <OptionButton
                key={option.value}
                pressed={editor.variant === option.value}
                onClick={() => editor.applyFineTuneMode(option.value)}
              >
                {option.label}
              </OptionButton>
            ))}
          </OptionGroup>
        )}

        {showSplitChoices && (
          <OptionGroup
            title={metadata.split ? "可用数据划分" : "选择数据划分"}
            hint={`点选后会把 ID、版本和数据集名称写入 YAML。共 ${splitChoices.length} 项。`}
          >
            {editor.queries.splitsQuery.isPending ? (
              <p className="text-xs text-muted-foreground">正在读取数据划分…</p>
            ) : editor.queries.splitsQuery.error ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>数据划分列表暂不可用。</span>
                <Button variant="link" size="xs" onClick={() => editor.queries.splitsQuery.refetch()}>
                  重试
                </Button>
              </div>
            ) : splitChoices.length ? (
              <>
                <Input
                  type="search"
                  aria-label="搜索数据划分"
                  placeholder="搜索名称或 ID…"
                  value={splitSearch}
                  onChange={(event) => setSplitSearch(event.target.value)}
                  className="h-8 text-xs"
                />
                <div className="max-h-52 overflow-y-auto">
                  {filteredSplitChoices.map((split) => (
                    <OptionButton
                      key={split.id}
                      pressed={metadata.split?.id === split.id && metadata.split.version === split.version}
                      onClick={() => selectSplit(split)}
                      title={`v${split.version} · 训练 ${split.counts.train ?? 0} · 验证 ${split.counts.val ?? 0} · 测试 ${split.counts.test ?? 0}`}
                    >
                      {split.name} · v{split.version}
                    </OptionButton>
                  ))}
                  {filteredSplitChoices.length === 0 && (
                    <p className="py-2 text-xs text-muted-foreground">没有匹配的数据划分。</p>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  显示 {filteredSplitChoices.length} / {splitChoices.length} 项
                </span>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">还没有可用的数据划分。</p>
            )}
          </OptionGroup>
        )}

        {showFederatedChoices && (
          <OptionGroup
            title={metadata.federatedSplit ? "可用联邦划分" : "选择联邦划分"}
            hint={`共 ${federatedChoices.length} 项。`}
          >
            {editor.queries.federatedQuery.isPending ? (
              <p className="text-xs text-muted-foreground">正在读取联邦划分…</p>
            ) : editor.queries.federatedQuery.error ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>联邦划分列表暂不可用。</span>
                <Button variant="link" size="xs" onClick={() => editor.queries.federatedQuery.refetch()}>
                  重试
                </Button>
              </div>
            ) : federatedChoices.length ? (
              <>
                <Input
                  type="search"
                  aria-label="搜索联邦划分"
                  placeholder="搜索名称、数据集或 ID…"
                  value={federatedSearch}
                  onChange={(event) => setFederatedSearch(event.target.value)}
                  className="h-8 text-xs"
                />
                <div className="max-h-52 overflow-y-auto">
                  {filteredFederatedChoices.map((split) => (
                    <OptionButton
                      key={split.id}
                      pressed={metadata.federatedSplit === split.id}
                      onClick={() => selectFederatedSplit(split)}
                      title={`${split.dataset} · ${split.counts.clients} 个客户端`}
                    >
                      {split.name}
                    </OptionButton>
                  ))}
                  {filteredFederatedChoices.length === 0 && (
                    <p className="py-2 text-xs text-muted-foreground">没有匹配的联邦划分。</p>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  显示 {filteredFederatedChoices.length} / {federatedChoices.length} 项
                </span>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">还没有可用的联邦划分。</p>
            )}
          </OptionGroup>
        )}

        {(editor.checkpointRequired || editor.federated || Boolean(metadata.checkpoint)) && (
          <OptionGroup title="源模型引用">
            <p className="text-xs text-muted-foreground">
              {metadata.checkpoint
                ? editor.checkpoint
                  ? `${editor.checkpoint.name} · ${editor.checkpoint.model.type ?? "权重"}`
                  : `YAML 中的 ID：${metadata.checkpoint}`
                : "选择后会写入 batteryland.checkpoint，并同步模型参数。"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => editor.setPickerOpen(true)}>
                {metadata.checkpoint ? "更换源模型" : "选择源模型"}
              </Button>
              {metadata.checkpoint && (
                <Button size="sm" variant="ghost" onClick={editor.clearCheckpoint}>
                  清除引用
                </Button>
              )}
            </div>
            {editor.checkpointError && (
              <p className="text-xs text-destructive">所选权重无法读取，请重新选择。</p>
            )}
          </OptionGroup>
        )}

        {editor.queries.resourcesQuery.error && (
          <p className="text-xs text-muted-foreground">
            GPU 列表暂不可用；仍可在 YAML 中填写 auto 或 cuda:N。
          </p>
        )}

        <div className="border-t border-border pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold">规则检查</h3>
            <span className="text-[11px] text-muted-foreground">
              {diagnostics.length ? `${diagnostics.length} 项` : "无本地问题"}
            </span>
          </div>
          {diagnostics.length ? (
            <ul className="flex flex-col gap-1.5">
              {diagnostics.slice(0, 8).map((item) => (
                <li key={`${item.from}:${item.to}:${item.message}`}>
                  <button
                    type="button"
                    className="flex w-full items-start gap-1.5 rounded px-1 py-1 text-left text-xs text-destructive hover:bg-destructive/5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    onClick={() => jumpTo(item.from)}
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{item.message}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-1.5 text-xs text-success">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>当前 YAML 通过本地规则检查。</span>
            </div>
          )}
          {diagnostics.length > 8 && (
            <p className="mt-1 text-xs text-muted-foreground">
              还有 {diagnostics.length - 8} 项，请查看编辑器标记。
            </p>
          )}
        </div>

        {editor.queries.tasksQuery.error && (
          <Alert>
            <AlertDescription className="text-xs">
              任务目录暂不可用，任务名称仍可直接编辑；最终以服务端校验为准。
            </AlertDescription>
          </Alert>
        )}
      </aside>
    </div>
  )
}

function OptionGroup({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-border pt-3">
      <h3 className="text-xs font-semibold">{title}</h3>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </section>
  )
}

function OptionButton({
  children,
  onClick,
  pressed,
  title,
}: {
  children: React.ReactNode
  onClick: () => void
  pressed?: boolean
  title?: string
}) {
  return (
    <Button
      type="button"
      variant={pressed ? "secondary" : "ghost"}
      size="sm"
      aria-pressed={pressed}
      title={title}
      className="h-auto min-h-8 w-full justify-start whitespace-normal px-2 py-1.5 text-left text-xs"
      onClick={onClick}
    >
      <Plus className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{children}</span>
    </Button>
  )
}

function fieldHelp(path: string, checkpointId: string, editor: EditorController): string {
  const descriptions: Record<string, string> = {
    batteryland: "BatteryLand 实验绑定信息：名称、数据划分和可选的源模型。它们都保存在 YAML 中。",
    "batteryland.name": "保存到实验记录的名称。请填写 1–200 个字符，首尾不要留空格。",
    "batteryland.split": "普通数据划分引用，由 ID 和版本组成；从右侧点选可用划分会自动补齐。",
    "batteryland.split.id": "已保存数据划分的 ID。可从右侧候选中选择，版本会一起写入。",
    "batteryland.split.version": "所选数据划分的固定版本；重新选择右侧候选会同步更新。",
    "batteryland.federated_split": "联邦划分 ID。联邦任务用它代替普通 split。",
    "batteryland.checkpoint": "源模型权重的 ID。微调和评估需要权重；普通训练不应绑定源模型。",
    "task.type": "训练任务类型。点选右侧候选会直接写入 YAML，任务其余参数仍由你在 YAML 中编辑。",
    "mate.device": "填写 auto 或资源列表中的 cuda:N。自动选择会使用当前可用设备。",
    "task.params.rounds": "联邦训练的聚合轮数，需要是正整数。",
    "task.params.local_epochs": "每个客户端每轮的本地训练遍数，需要是正整数。",
  }
  if (descriptions[path]) return descriptions[path]
  if (path.startsWith("task.params.strategy")) {
    return (
      strategyDescription(editor.selectedStrategy?.name ?? "", editor.selectedStrategy) ??
      "在 YAML 的 task.params.strategy 中填写算法名称和参数。"
    )
  }
  if (path.startsWith("batteryland.")) {
    return "BatteryLand 元数据由页面读取并映射到现有校验和保存请求；请按字段名称填写。"
  }
  if (path.includes(".params."))
    return "组件参数按组件目录中的 schema 检查；将光标放在参数名上可查看类型、默认值和说明。"
  if (checkpointId && editor.checkpoint)
    return "当前 YAML 已关联源模型；模型结构已从所选权重同步，可继续手动调整。"
  return "将光标放在字段或值上，可查看此处适用的候选和规则。"
}
