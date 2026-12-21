import { Alert, Button, Segmented, Select } from "antd"
import { CircleHelp, Lightbulb } from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import { deviceName } from "../../../contracts/http/devices"
import type { EditorTarget } from "../../editor/completions"
import { describeField } from "../../editor/fields"
import { valuesFor } from "../../editor/suggestions"
import { definitionOf, fieldsIn } from "../../editor/yamlFields"
import { AsyncView } from "../../ui/AsyncView"
import { feature } from "../../ui/feature"
import { inputShape } from "../../ui/format"
import type { useDraft } from "./useDraft"
import type { useExperimentInputs } from "./useExperimentInputs"
import { Validation } from "./Validation"
import { YamlIndex } from "./YamlIndex"

const Editor = feature(() => import("../../editor/ConfigEditor"))
interface Props {
  domains?: ReactNode
  draft: ReturnType<typeof useDraft>
  inputs: ReturnType<typeof useExperimentInputs>
  dark: boolean
  target?: EditorTarget
  locate: (target: EditorTarget) => void
}

export function YamlEditor({ draft, inputs, dark, target, locate, domains }: Props) {
  const { item, saved, mode, setMode, config, problems, busy, archived, needsSave, saveDraft, canSave, update } = draft
  const [selected, setSelected] = useState("model")
  const [inspect, setInspect] = useState(false)
  const diagnosing = inspect && !!domains
  const [show, setShow] = useState(true)
  const [edit, setEdit] = useState<{ text: string; canonical: string; names: typeof draft.names }>()
  const canonical = item?.yaml ?? ""
  const original = useMemo(() => saved && draft.names.display(saved.yaml), [saved, draft.names])
  const yaml = useMemo(
    () =>
      edit && edit.canonical === canonical && edit.names === draft.names ? edit.text : draft.names.display(canonical),
    [canonical, edit, draft.names],
  )
  const { entries, sections } = useMemo(() => fieldsIn(yaml), [yaml])
  if (!item) return null
  const taskScope = sections.find((scope) => scope.toLowerCase() === "task")
  const task = taskScope ? entries.get(`${taskScope}.type`) : undefined
  const key = entries.has(selected) ? selected : (sections[0] ?? "mate")
  const definition = definitionOf(entries.get(key)?.value, entries)
  const registry = draft.registry.data
  const hints = { registry, partitions: inputs.options, devices: inputs.devices, names: draft.names }
  const help = describeField(key, entries, registry)
  const { current, component, choices, typePath } = help.context ?? {}
  const error = archived ? undefined : problems[0]
  return (
    <>
      <div className="experiment-row config-row">
        {saved || domains ? (
          <Segmented<"YAML" | "差异" | "域分析">
            aria-label="配置视图"
            value={diagnosing ? "域分析" : mode}
            onChange={(value) => {
              setInspect(value === "域分析")
              if (value !== "域分析") setMode(value)
            }}
            options={["YAML", ...(saved ? ["差异" as const] : []), ...(domains ? ["域分析" as const] : [])]}
          />
        ) : (
          <strong>YAML</strong>
        )}
        {!diagnosing && mode === "YAML" && task?.value && (
          <button
            type="button"
            className="link truncate"
            title="定位到 task.type"
            onClick={() => {
              setShow(true)
              setSelected(task.path)
              locate({ field: task.path })
            }}
          >
            {config?.platform?.task ?? task.value}
          </button>
        )}
        <span className="context">
          {diagnosing
            ? "源域与目标域"
            : mode === "差异"
              ? "已保存版本与当前草稿"
              : archived
                ? "已归档 · 只读"
                : "Ctrl+Space 补全 · Ctrl+S 保存"}
        </span>
        <span className="spacer" />
        {config && (
          <span className="context">
            {deviceName(config.device)} · {inputShape(config)}
          </span>
        )}
        <Validation
          draft={draft}
          inputs={inputs}
          locate={(target) => {
            setInspect(false)
            locate(target)
          }}
        />
        {!diagnosing && mode === "YAML" && (
          <Button
            type="text"
            size="small"
            icon={<CircleHelp size={15} />}
            aria-pressed={show}
            onClick={() => setShow(!show)}
          >
            编写提示
          </Button>
        )}
      </div>
      {draft.references.error && (
        <Alert
          type="warning"
          title="资源名称加载失败，暂时显示原始引用。"
          action={
            <Button size="small" onClick={() => void draft.references.refetch()}>
              重新加载
            </Button>
          }
        />
      )}
      {draft.registry.error && (
        <Alert
          type="error"
          title={draft.registry.error.message}
          action={
            <Button size="small" onClick={() => draft.registry.refetch()}>
              重载组件库
            </Button>
          }
        />
      )}
      {draft.updated && !archived && !error && (
        <Alert type="warning" title="组件版本或选择已变更。请核对上传的源码，保存后实验将使用新版本。" />
      )}
      {error && (
        <Alert
          type="error"
          title={`第 ${error.line} 行 · ${error.message}${problems.length > 1 ? `（共 ${problems.length} 项）` : ""}`}
          action={
            <Button size="small" onClick={() => locate({ line: error.line, column: error.column })}>
              定位问题
            </Button>
          }
        />
      )}
      {diagnosing && domains}
      <div className="yaml-editor" hidden={diagnosing}>
        <AsyncView label="实验配置">
          <Editor
            text={yaml}
            dark={dark}
            original={mode === "差异" ? original : undefined}
            problems={archived ? [] : problems}
            suspended={busy}
            hints={hints}
            onField={setSelected}
            target={target}
            onEdit={
              archived
                ? undefined
                : (text) => {
                    const canonical = saved && text === original ? saved.yaml : draft.names.resolve(text)
                    setEdit({ canonical, text, names: draft.names })
                    update({ yaml: canonical })
                  }
            }
            onSave={() => {
              if (draft.changed) void draft.exportYaml()
              else if (!busy && canSave && needsSave) saveDraft.mutate(false)
            }}
          />
        </AsyncView>
        {show && mode === "YAML" && (
          <aside className="yaml-help" aria-label="编写提示">
            <div className="yaml-current">
              <h2>
                <Lightbulb size={15} /> {help.label}
              </h2>
              {typePath && current && choices?.length ? (
                <div className="yaml-type">
                  <Select
                    showSearch
                    aria-label="选择组件类型"
                    size="small"
                    style={{ width: "100%" }}
                    value={component?.type ?? current}
                    disabled={busy || archived}
                    options={choices.map((c) => ({
                      value: c.type,
                      label: c.type + (c.registration?.origin === "uploaded" ? " · 上传" : ""),
                    }))}
                    onChange={(type) => {
                      draft.chooseType(typePath, type)
                      locate({ field: typePath })
                    }}
                  />
                  {key === typePath && <small className="context">切换类型会保留原参数。</small>}
                </div>
              ) : null}
              {help.description && <p>{help.description}</p>}
              {help.range && <p className="context">{help.range}</p>}
              {definition && (
                <p>
                  <button type="button" className="link" onClick={() => locate({ field: definition.path })}>
                    {definition.path} · 第 {definition.line} 行{definition.value && ` · ${definition.value}`}
                  </button>
                </p>
              )}
              {!archived && entries.has(key) && valuesFor(key, entries, hints).size > 0 && (
                <button className="link" type="button" onClick={() => locate({ field: key, suggest: true })}>
                  在编辑器中补全
                </button>
              )}
            </div>
            <YamlIndex
              entries={entries}
              sections={sections}
              registry={registry}
              current={key}
              locate={(point) => {
                if ("field" in point) setSelected(point.field)
                locate(point)
              }}
            />
          </aside>
        )}
      </div>
    </>
  )
}
