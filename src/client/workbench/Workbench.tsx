import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Result, Spin } from "antd"
import { FileCode2 } from "lucide-react"
import { useRef, useState } from "react"
import { defaultQuery, type IndexedFile, type Library } from "../../contracts/http/data"
import { baselineName } from "../../contracts/http/experiments"
import { changedServiceMessage, type Task } from "../../contracts/http/system"
import { useServiceChanged } from "../api/query"
import { CloseDocument } from "../editor/CloseDocument"
import { useDocuments } from "../editor/documents"
import { type Browse, Overview, Welcome } from "../features/data/Overview"
import { libraryQuery, useSourceActions } from "../features/data/queries"
import { RegistrationDialog, Resources } from "../features/data/Resources"
import { totals } from "../features/data/summary"
import { openGuide, useGuideLocation } from "../features/docs/location"
import { type ExperimentGroup, type ExperimentRequest, experimentsQuery } from "../features/experiments/queries"
import type { EvaluationSelection } from "../features/models/Evaluation"
import { weightKey } from "../features/models/queries"
import { runQuery } from "../features/runs/queries"
import { AsyncView } from "../ui/AsyncView"
import { returnToWorkbench } from "../ui/address"
import { feature } from "../ui/feature"
import { count } from "../ui/format"
import { OpenReference } from "../ui/ResourceActions"
import { EditorGroups, type WorkTab } from "./EditorGroups"
import { Frame } from "./Frame"
import { useSettingsLocation } from "./settingsLocation"
import { useCurves } from "./useCurves"
import "./workbench.css"
import "../features/data/data.css"
import { isPage, useNavigation, useSelection } from "./navigation"
import type { Appearance } from "./Settings"

const StartEvaluation = feature(() => import("../features/models/StartEvaluation"))
const Guide = feature(() => import("../features/docs/Guide"))
const DiagnosisDrawer = feature(() => import("../features/transfer/DiagnosisDrawer"))
const TextEditor = feature(() => import("../editor/TextEditor"))
const FileList = feature(() => import("../features/data/FileList"))
const Datasets = feature(() => import("../features/datasets/Datasets"))
const Experiments = feature(() => import("../features/experiments/Experiments"))
const Federation = feature(() => import("../features/federation/Federation"))
const Models = feature(() => import("../features/models/Models"))
const ResearchNavigator = () => import("./ResearchNavigator")
const Studies = feature(() => import("../features/studies/Studies"))
const StudyNavigator = feature(async () => ({ default: (await ResearchNavigator()).StudyNavigator }))
const ComponentLibrary = feature(() => import("../features/components/ComponentLibrary"))
const ComponentNavigator = feature(async () => ({ default: (await ResearchNavigator()).ComponentNavigator }))
const DatasetNavigator = feature(async () => ({ default: (await ResearchNavigator()).DatasetNavigator }))
const ExperimentNavigator = feature(async () => ({ default: (await ResearchNavigator()).ExperimentNavigator }))
const FederationNavigator = feature(async () => ({ default: (await ResearchNavigator()).FederationNavigator }))
const ModelNavigator = feature(async () => ({ default: (await ResearchNavigator()).ModelNavigator }))
export function Workbench(appearance: Appearance) {
  const changed = useServiceChanged()
  const { data, error, refetch } = useQuery({ ...libraryQuery, enabled: !changed })
  const reload = <Button onClick={() => location.reload()}>重新载入</Button>
  if (!data)
    return (
      <div className="center">
        {error || changed ? (
          <Result
            status="warning"
            title="无法打开工作台"
            subTitle={changed ? changedServiceMessage : error?.message}
            extra={changed ? reload : <Button onClick={() => void refetch()}>重新连接</Button>}
          />
        ) : (
          <>
            <Spin />
            正在打开 BatteryLand…
          </>
        )}
      </div>
    )
  return <Session {...appearance} library={data} offline={!!error} changed={changed} />
}

function Session({
  library,
  offline,
  dark,
  preference,
  onTheme,
  changed,
}: Appearance & { library: Library; offline: boolean; changed: boolean }) {
  const { modal, message } = App.useApp()
  const cache = useQueryClient()
  const {
    source,
    page,
    query,
    versionId,
    navigate: changePage,
    activeDocument,
    activate: changeDocument,
  } = useNavigation(library)
  const guide = useGuideLocation()
  const settings = useSettingsLocation()
  const [guideHost, setGuideHost] = useState<HTMLDivElement | null>(null)
  const navigation = useRef(0)
  function navigate(...args: Parameters<typeof changePage>) {
    navigation.current++
    returnToWorkbench()
    const [next, , targetSource] = args
    if (next === "files" && !source && !targetSource) return beginRegistration("files")
    changePage(...args)
  }
  function activate(id: string) {
    navigation.current++
    returnToWorkbench()
    changeDocument(id)
  }
  const { register, refresh, remove, select } = useSourceActions()
  const { docs, modified, open, close, closing, keepOpen, track, create } = useDocuments(activate)
  const [drawer, setDrawer] = useState(false)
  const [diagnosis, setDiagnosis] = useState<Task>()
  const [allSources, setAllSources] = useState(library.sources.length > 1)
  const aggregated = allSources && library.sources.length > 1
  const [registrationTarget, setRegistrationTarget] = useState<"files" | "overview">()
  const [experimentId, setExperimentId] = useSelection(library.instance, "experiment")
  const [simulationId, setSimulationId] = useSelection(library.instance, "simulation")
  const [start, setStart] = useState<ExperimentRequest | undefined>(() =>
    experimentId ? { resume: experimentId } : undefined,
  )
  const [simulation, setSimulation] = useState<ExperimentRequest | undefined>(() =>
    simulationId ? { resume: simulationId } : undefined,
  )
  const [selectedSplit, setSelectedSplit] = useSelection(library.instance, "split")
  const [evaluation, setEvaluation] = useState<{ split?: string; weights?: string }>()
  const [modelEvaluation, setModelEvaluation] = useState<EvaluationSelection>({ split: "" })
  const [studyId, setStudyId] = useSelection(library.instance, "study")
  const [componentId, setComponentId] = useSelection(library.instance, "component")
  const [modelId, setModelId] = useSelection(library.instance, "model")
  const [group, setGroup] = useState<ExperimentGroup>("all")
  const activateCurve = (id: string, origin: string) => {
    if (origin !== source?.id) navigate(page, defaultQuery, origin)
    activate(id)
  }
  const curves = useCurves(library, dark, activateCurve)
  const fileInput = useRef<HTMLInputElement>(null)
  const total = totals(source)
  const active =
    curves.open.some((tab) => tab.id === activeDocument) || docs.some((doc) => doc.id === activeDocument)
      ? activeDocument
      : page
  const busy = refresh.isPending || register.isPending || remove.isPending || select.isPending
  const openFile = () => fileInput.current?.click()
  const dataPage = page === "files" ? "files" : "overview"
  function beginRegistration(target: typeof dataPage) {
    register.reset()
    setDrawer(false)
    setRegistrationTarget(target)
  }
  const startRegistration = () => beginRegistration(dataPage)
  const chooseSource = (id: string) => {
    setAllSources(false)
    navigate(registrationTarget ?? dataPage, defaultQuery, id)
    setDrawer(false)
    setRegistrationTarget(undefined)
  }
  const browse: Browse = (options) => {
    navigate("files", { ...defaultQuery, ...options })
    setDrawer(false)
  }
  const openDataset = (id: string, split?: string) => {
    setSelectedSplit(split ?? "")
    navigate("datasets", query, source?.id, id)
  }
  const inspectSplit = (version?: string, split?: string) => {
    if (version) setSelectedSplit(split ?? "")
    navigate("datasets", query, source?.id, version)
  }
  const createExperiment = (version: string, split: string, name: string, yaml?: string) => {
    setStart({ version, split, name: yaml ? name : baselineName(name), yaml })
    navigate("experiments")
  }
  const showModel = (id: string) => {
    if (id !== modelId && id.startsWith(weightKey(""))) setModelEvaluation({ split: "" })
    setModelId(id)
    navigate("models")
  }
  function showExperiments() {
    setStart({ group: "all" })
    navigate("experiments")
    setDrawer(false)
  }
  async function openExperiment(ref: { experimentId: string } | { taskId: string }) {
    const token = ++navigation.current
    try {
      const taskId = "taskId" in ref ? ref.taskId : undefined
      const [items, task] = await Promise.all([
        cache.fetchQuery({ ...experimentsQuery, staleTime: 0 }),
        taskId ? cache.fetchQuery(runQuery(taskId)) : undefined,
      ])
      if (token !== navigation.current) return
      const id = "experimentId" in ref ? ref.experimentId : task?.experimentId
      const experiment = items.find((e) => e.id === id)
      if (!experiment) throw new Error("未找到该实验，可能已经删除。")
      if (experiment.kind === "federated") {
        setSimulation({ experiment, taskId })
        navigate("federation")
      } else {
        setStart({ experiment, taskId })
        navigate("experiments")
      }
      setDrawer(false)
    } catch (error) {
      if (token === navigation.current) message.error((error as Error).message)
    }
  }
  const showRun = (id: string) => void openExperiment({ taskId: id })
  const showTask = (task: Task) => {
    if (task.kind === "run") showRun(task.id)
    else if (task.kind === "study") {
      setStudyId(task.id)
      navigate("studies")
    } else if (task.kind === "weight") showModel(weightKey(task.id))
    else if (task.kind === "model") showModel(task.id)
    else setDiagnosis(task)
  }
  const preview = (files: IndexedFile[], initialCycle?: number, origin = source?.id, expected?: string) =>
    curves.preview(files, origin, initialCycle, expected)
  const selectTab = (key: string) => {
    if (isPage(key)) return navigate(key)
    const curve = curves.open.find((t) => t.id === key)
    if (curve) activateCurve(key, curve.sourceId)
    else activate(key)
  }
  const resources =
    page !== "overview" && page !== "files" ? (
      <AsyncView label="资源列表">
        {page === "datasets" ? (
          <DatasetNavigator
            version={versionId}
            split={selectedSplit}
            onOpen={(id, split) => {
              openDataset(id, split)
              setDrawer(false)
            }}
          />
        ) : page === "federation" ? (
          <FederationNavigator
            id={simulationId}
            onOpen={(experiment) => {
              setSimulation({ experiment })
              navigate("federation")
              setDrawer(false)
            }}
          />
        ) : page === "studies" ? (
          <StudyNavigator
            id={studyId}
            onOpen={(id) => {
              setStudyId(id)
              setDrawer(false)
            }}
          />
        ) : page === "components" ? (
          <ComponentNavigator
            id={componentId}
            onOpen={(id) => {
              setComponentId(id)
              setDrawer(false)
            }}
          />
        ) : page === "models" ? (
          <ModelNavigator
            id={modelId}
            onOpen={(id) => {
              setModelId(id)
              setDrawer(false)
            }}
          />
        ) : (
          <ExperimentNavigator
            id={experimentId}
            showList={showExperiments}
            onOpen={(experiment) => {
              setStart({ experiment })
              navigate("experiments")
              setDrawer(false)
            }}
          />
        )}
      </AsyncView>
    ) : (
      <Resources
        sources={library.sources}
        source={source}
        group={page === "files" ? query.group : undefined}
        busy={busy}
        refreshing={refresh.isPending}
        onBrowse={browse}
        onSource={chooseSource}
        onRegister={startRegistration}
        onRefresh={() => source && refresh.mutate(source.id)}
        onRemove={() =>
          source &&
          modal.confirm({
            title: source.origin === "upload" ? "移除上传副本和索引？" : "移除数据源？",
            content:
              source.origin === "upload"
                ? `本次将删除服务器上的上传副本 ${source.name}（${count(total.files)} 个电芯文件及附带标签）和对应索引。历史版本保留，但无法再访问此副本。本机原文件保持不变。`
                : `将移除 ${source.name} 的 ${count(total.files)} 条索引和 ${count(total.selected)} 项选择。历史数据集版本将保留，需依赖此目录的操作会暂停。原始文件不受影响。`,
            okText: source.origin === "upload" ? "删除上传副本" : "移除索引",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: () => remove.mutateAsync(source),
          })
        }
      />
    )
  const views = {
    overview: source ? (
      <Overview
        onPreview={(cell, cycle) => preview([cell], cycle, cell.sourceId, cell.review.digest)}
        all={aggregated}
        onScope={setAllSources}
        source={source}
        sources={library.sources}
        dark={dark}
        visible={!guide && !settings && active === "overview"}
        onBrowse={(id, options) => navigate("files", options, id)}
      />
    ) : (
      <Welcome onRegister={startRegistration} onFile={openFile} onGuide={() => openGuide()} />
    ),
    files: source && page === "files" && (
      <AsyncView label="文件目录">
        <FileList
          key={`${source.id}-${source.scannedAt}`}
          source={source}
          visible={!guide && !settings && active === "files"}
          options={query}
          busy={busy}
          onQuery={(next) => navigate("files", next)}
          onSelect={(change) => select.mutate({ id: source.id, change })}
          onPreview={preview}
          onDataset={openDataset}
        />
      </AsyncView>
    ),
    datasets: (
      <AsyncView label="数据集与划分">
        <Datasets
          versionId={versionId}
          onVersion={openDataset}
          splitId={selectedSplit}
          onPredict={(split) => setEvaluation({ split })}
          onExperiment={createExperiment}
          onBrowse={(sourceId, options) => navigate("files", { ...defaultQuery, ...options }, sourceId)}
          onStart={() => browse()}
        />
      </AsyncView>
    ),
    experiments: (
      <AsyncView label="实验">
        <Experiments
          visible={!guide && !settings && active === "experiments"}
          dark={dark}
          start={start}
          group={group}
          onGroup={setGroup}
          onSelect={setExperimentId}
          onPreview={(sourceId, file, cycle, digest) => preview([file], cycle, sourceId, digest)}
          onConsume={() => setStart(undefined)}
          onRun={showRun}
          onModel={showModel}
          onEvaluate={(weights) => setEvaluation({ weights })}
          onBrowse={inspectSplit}
        />
      </AsyncView>
    ),
    federation: (
      <AsyncView label="联邦学习">
        <Federation
          visible={!guide && !settings && active === "federation"}
          dark={dark}
          start={simulation}
          onConsume={() => setSimulation(undefined)}
          onSelect={setSimulationId}
          onModel={showModel}
          onEvaluate={(weights) => setEvaluation({ weights })}
          onPreview={(sourceId, file, cycle, digest) => preview([file], cycle, sourceId, digest)}
          onRun={showRun}
          onBrowse={inspectSplit}
        />
      </AsyncView>
    ),
    studies: (
      <AsyncView label="域差异分析">
        <Studies
          id={studyId}
          onSelect={setStudyId}
          dark={dark}
          onWeights={(id) => showModel(weightKey(id ?? ""))}
          onPreview={(sourceId, file, cycle, digest) => preview([file], cycle, sourceId, digest)}
          onDatasets={() => navigate("datasets")}
        />
      </AsyncView>
    ),
    components: (
      <AsyncView label="组件库">
        <ComponentLibrary onModels={() => navigate("models")} dark={dark} id={componentId} onSelect={setComponentId} />
      </AsyncView>
    ),
    models: (
      <AsyncView label="模型库">
        <Models
          dark={dark}
          visible={!guide && !settings && active === "models"}
          id={modelId}
          evaluation={modelEvaluation}
          onEvaluationChange={setModelEvaluation}
          onSelect={setModelId}
          onTraining={showExperiments}
          onExperiment={createExperiment}
          onRun={showRun}
          onBrowse={inspectSplit}
        />
      </AsyncView>
    ),
  }
  const tabs: WorkTab[] = [...curves.tabs]
  for (const doc of docs) {
    const sameName = docs.filter((other) => other.name === doc.name)
    tabs.push({
      key: doc.id,
      destroyOnHidden: true,
      icon: <FileCode2 size={15} />,
      label: (
        <span className="tab-label truncate" title={doc.name}>
          {modified.has(doc.id) ? "● " : ""}
          {doc.name}
          {sameName.length > 1 ? `（${sameName.indexOf(doc) + 1}）` : ""}
        </span>
      ),
      children: (
        <AsyncView label="本机编辑器">
          <TextEditor key={doc.id} doc={doc} dark={dark} onChange={track} />
        </AsyncView>
      ),
    })
  }

  return (
    <>
      <input
        type="file"
        ref={fileInput}
        multiple
        hidden
        onChange={(event) => {
          void open(Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      {evaluation && (
        <AsyncView label="新建评估实验">
          <StartEvaluation
            {...evaluation}
            onClose={() => setEvaluation(undefined)}
            onTraining={() => {
              setEvaluation(undefined)
              showExperiments()
            }}
            onBrowse={(version, split) => {
              setEvaluation(undefined)
              inspectSplit(version, split)
            }}
            onExperiment={(...args) => {
              setEvaluation(undefined)
              createExperiment(...args)
            }}
          />
        </AsyncView>
      )}
      {closing && <CloseDocument {...closing} keepOpen={keepOpen} />}
      <OpenReference
        value={async (ref) => {
          if (ref.kind === "weight") return showModel(weightKey(ref.id))
          if (ref.kind === "model") return showModel(ref.id)
          if (ref.kind === "run") return showRun(ref.id)
          if (ref.kind === "experiment") return openExperiment({ experimentId: ref.id })
        }}
      >
        <Frame
          library={library}
          source={source}
          page={page}
          documentOpen={active !== page}
          connection={changed ? "changed" : offline ? "offline" : "online"}
          busy={busy}
          resources={guide ? <div ref={setGuideHost} className="guide-host" /> : resources}
          drawer={drawer}
          setDrawer={setDrawer}
          dark={dark}
          preference={preference}
          onTheme={onTheme}
          browse={browse}
          navigate={navigate}
          reading={!!guide}
          settings={settings}
          onGuide={() => openGuide()}
          openFile={openFile}
          create={create}
          showTask={showTask}
          showRun={showRun}
          onInspect={(id) => navigate("files", id === source?.id ? query : defaultQuery, id)}
        >
          {changed ? (
            <Alert
              type="error"
              title={changedServiceMessage}
              action={<Button onClick={() => location.reload()}>重新载入</Button>}
            />
          ) : (
            offline && <Alert type="error" title="连接中断，正在重新连接。当前显示上次读取的索引。" />
          )}
          {source?.issue && (
            <Alert
              type="warning"
              title={`保留上次索引。${source.issue}`}
              action={
                <Button onClick={() => refresh.mutate(source.id)} loading={refresh.isPending}>
                  重试
                </Button>
              }
            />
          )}
          {guide && (
            <AsyncView label="文档">
              <Guide
                version={library.version}
                host={guideHost}
                location={guide}
                onMenu={() => setDrawer(true)}
                onPick={() => setDrawer(false)}
                onReturn={returnToWorkbench}
                onPage={navigate}
              />
            </AsyncView>
          )}
          <EditorGroups
            views={views}
            page={page}
            tabs={tabs}
            active={active}
            onSelect={selectTab}
            onClose={(key, after) => {
              const doc = docs.find((doc) => doc.id === key)
              if (doc) close(doc, after)
              else {
                curves.close(key)
                after()
              }
            }}
          />
        </Frame>
      </OpenReference>
      {diagnosis && (
        <AsyncView label="域诊断">
          <DiagnosisDrawer task={diagnosis} dark={dark} onClose={() => setDiagnosis(undefined)} />
        </AsyncView>
      )}
      {registrationTarget && (
        <RegistrationDialog
          windows={library.windows}
          suggestedPath={library.suggestedPath}
          onAdded={chooseSource}
          busy={register.isPending}
          error={register.error}
          onCancel={() => setRegistrationTarget(undefined)}
          onSubmit={(path) => register.mutate({ path }, { onSuccess: ({ id }) => chooseSource(id) })}
        />
      )}
    </>
  )
}
