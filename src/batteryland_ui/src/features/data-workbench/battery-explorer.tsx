import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleCheck, X } from "lucide-react"
import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { api } from "@/api/client"
import type { Battery, DataSource, Schema } from "@/api/types"
import { ErrorNotice, Loading } from "@/components/common"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { Panel } from "@/components/layout"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { DatasetDescriptionIndex } from "@/lib/dataset-roots"
import { invalidateQueries, qk } from "@/lib/query-keys"
import { batterySelection, countSelection, includes, type Selection, sourceSelection } from "@/lib/selection"
import { BatteryDetails } from "./battery-details"
import { BatteryList } from "./battery-list"
import { CreateDatasetDialog } from "./create-dataset-dialog"
import { FolderTree } from "./folder-tree"
import { LogicalDatasetDetails, LogicalDatasetList } from "./logical-datasets"
import type { BatteryViewMode, ViewMode } from "./model"
import { SelectionBasketDialog, SelectionCartBar } from "./selection-basket"
import { useCatalogScan } from "./use-catalog-scan"

export { AvailabilityTag } from "@/components/availability-tag"

type CatalogScan = ReturnType<typeof useCatalogScan>

type BatteryExplorerProps = {
  selection: Selection
  setSelection: Dispatch<SetStateAction<Selection>>
  allowLogicalDataset?: boolean
  createSplitPath?: string | null
  createDatasetHref?: string
  onContinue?: () => void
  datasetDescriptions?: DatasetDescriptionIndex
}

/**
 * The physical dataset workbench. The page owns the catalog scan so its status
 * line can sit between both tabs; the wizard keeps the self-contained variant.
 */
export function BatteryExplorer({ scan, ...props }: BatteryExplorerProps & { scan?: CatalogScan }) {
  return scan ? <BatteryExplorerContent {...props} scan={scan} /> : <BatteryExplorerWithScan {...props} />
}

function BatteryExplorerWithScan(props: BatteryExplorerProps) {
  const scan = useCatalogScan()
  return <BatteryExplorerContent {...props} scan={scan} />
}

function BatteryExplorerContent({
  selection,
  setSelection,
  allowLogicalDataset = true,
  createSplitPath = "/data?view=datasets&create=1&from_selection=1",
  createDatasetHref,
  onContinue,
  datasetDescriptions,
  scan,
}: BatteryExplorerProps & { scan: CatalogScan }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [mode, setMode] = useState<ViewMode>("physical")
  const [openSourceId, setOpenSourceId] = useState<string | null>(null)
  const [folderSearch, setFolderSearch] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [view, setView] = useState<BatteryViewMode>("cloud")
  const [detail, setDetail] = useState<string | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [cartPage, setCartPage] = useState(1)
  const [createOpen, setCreateOpen] = useState(false)
  const [createdName, setCreatedName] = useState<string | null>(null)
  const [datasetDetail, setDatasetDetail] = useState<string | null>(null)
  const [datasetName, setDatasetName] = useState("")
  const [datasetDescription, setDatasetDescription] = useState("")
  const [deleteTarget, setDeleteTarget] = useState<Schema["LogicalDataset"] | null>(null)

  const { catalogRunning, isSyncing } = scan
  const sourceQuery = useQuery({
    queryKey: qk.sources(),
    queryFn: ({ signal }) => api.sources(signal),
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  const sources = sourceQuery.data?.items ?? []
  const openSource = sources.find((source) => source.id === openSourceId) ?? null
  const selectedCount = countSelection(selection, sources)
  const selectionRows = useMemo(
    () => Object.values(selection).sort((left, right) => left.source_id.localeCompare(right.source_id)),
    [selection],
  )
  const selectionBody = useMemo<Schema["PreviewWrite"]>(
    () => ({ source_selections: selectionRows }),
    [selectionRows],
  )
  const selectionKey = JSON.stringify(selectionRows)

  const batteryQuery = useQuery({
    queryKey: qk.batteries(openSourceId, search, page),
    enabled: mode === "physical" && openSourceId !== null,
    queryFn: ({ signal }) =>
      api.batteries(
        {
          source_ids: openSourceId ? [openSourceId] : [],
          availability: "available",
          q: search,
          page,
          page_size: 120,
        },
        signal,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  const batteries = batteryQuery.data?.items ?? []
  const logicalQuery = useQuery({
    queryKey: qk.logicalDatasets(),
    queryFn: ({ signal }) => api.logicalDatasets(1, signal),
    enabled: mode === "logical",
    refetchInterval: catalogRunning ? 5_000 : false,
  })
  const cartPreview = useQuery({
    queryKey: qk.selectionPreview(selectionKey, cartPage),
    queryFn: ({ signal }) => api.selectionPreview(selectionBody, cartPage, signal),
    enabled: cartOpen && selectedCount > 0,
    placeholderData: keepPreviousData,
  })

  const createDataset = useMutation({
    mutationFn: () => {
      if (!datasetName.trim()) throw new Error("请填写逻辑数据集名称")
      return api.createLogicalDataset({
        name: datasetName.trim(),
        description: datasetDescription.trim(),
        source_selections: selectionRows,
      })
    },
    onSuccess: (dataset) => {
      invalidateQueries(client, qk.logicalDatasets())
      invalidateQueries(client, qk.sources())
      setSelection({})
      setCreateOpen(false)
      setCartOpen(false)
      setDatasetName("")
      setDatasetDescription("")
      setCreatedName(dataset.name)
      setMode("logical")
    },
  })
  const deleteDataset = useMutation({
    mutationFn: (id: string) => api.deleteLogicalDataset(id),
    onSuccess: () => {
      void invalidateQueries(client, qk.logicalDatasets())
      setDeleteTarget(null)
    },
  })

  useEffect(() => {
    if (!sources.length) return
    setSelection((current) => {
      let changed = false
      const next = { ...current }
      for (const source of sources) {
        const item = next[source.id]
        if (item && item.expected_revision !== source.revision) {
          next[source.id] = { ...item, expected_revision: source.revision }
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [sources, setSelection])

  function toggleBattery(battery: Battery, selected = !includes(selection, battery)) {
    const source = sources.find((item) => item.id === battery.source_id)
    if (source) {
      setSelection((current) => batterySelection(current, battery, source, selected))
    }
  }

  function selectRange(first: number, last: number) {
    const start = Math.min(first, last)
    const end = Math.max(first, last)
    setSelection((current) =>
      batteries.slice(start, end + 1).reduce((next, battery) => {
        const source = sources.find((item) => item.id === battery.source_id)
        return source ? batterySelection(next, battery, source, true) : next
      }, current),
    )
  }

  function closeSource() {
    setOpenSourceId(null)
    setSearch("")
    setPage(1)
  }

  function setWholeSource(source: DataSource, checked: boolean) {
    setSelection((current) => sourceSelection(current, source, checked))
  }

  function clearSelection() {
    setSelection({})
    setCartPage(1)
  }

  useEffect(() => {
    if (cartOpen && selectedCount === 0) setCartOpen(false)
  }, [cartOpen, selectedCount])

  const cartBar =
    selectedCount > 0 ? (
      <SelectionCartBar
        count={selectedCount}
        sourceCount={selectionRows.length}
        onOpen={() => {
          setCartPage(1)
          setCartOpen(true)
        }}
        onClear={clearSelection}
        onCreateDataset={allowLogicalDataset ? () => setCreateOpen(true) : undefined}
        onCreateSplit={createSplitPath ? () => navigate(createSplitPath) : undefined}
        onContinue={onContinue}
      />
    ) : null

  const physicalPanel = (
    <div className="flex flex-col gap-4">
      <Panel
        title="物理数据集"
        actions={
          <span className="text-xs text-muted-foreground">
            {sourceQuery.data?.total.toLocaleString() ?? "—"} 个数据来源
          </span>
        }
        bodyClassName="p-0"
      >
        {sourceQuery.isPending ? (
          <Loading />
        ) : openSource ? (
          <div className="p-4">
            <BatteryList
              source={openSource}
              batteries={batteries}
              total={batteryQuery.data?.total ?? 0}
              pending={batteryQuery.isPending}
              fetching={batteryQuery.isFetching}
              placeholder={batteryQuery.isPlaceholderData}
              selection={selection}
              view={view}
              onViewChange={setView}
              search={search}
              onSearchChange={setSearch}
              page={page}
              onPageChange={setPage}
              onToggle={toggleBattery}
              onSelectRange={selectRange}
              onSetWholeSource={setWholeSource}
              onOpenDetail={setDetail}
              onClose={closeSource}
            />
          </div>
        ) : (
          <FolderTree
            sources={sources}
            folderSearch={folderSearch}
            onFolderSearchChange={setFolderSearch}
            selection={selection}
            datasetDescriptions={datasetDescriptions}
            onSetWholeSource={setWholeSource}
            onOpenSource={setOpenSourceId}
            createDatasetHref={createDatasetHref}
          />
        )}
      </Panel>
      {cartBar}
    </div>
  )

  const logicalPanel = (
    <div className="flex flex-col gap-4">
      <LogicalDatasetList
        query={logicalQuery}
        onOpen={setDatasetDetail}
        onDelete={setDeleteTarget}
        onCreateSplit={(dataset) =>
          navigate(`/splits?create=1&logical_dataset_id=${encodeURIComponent(dataset.id)}`)
        }
      />
      {cartBar}
    </div>
  )

  return (
    <div id="battery-catalog" className="flex scroll-mt-6 flex-col gap-4">
      <ErrorNotice error={sourceQuery.error ?? batteryQuery.error ?? logicalQuery.error} />
      {createdName && (
        <Alert className="border-success/30 bg-success/10 py-2 [&>svg]:text-success">
          <CircleCheck aria-hidden="true" />
          <AlertDescription className="flex items-start justify-between gap-3 text-success">
            <span>已保存逻辑数据集“{createdName}”，现在可以在逻辑数据集列表中查看。</span>
            <button
              type="button"
              aria-label="关闭提示"
              className="-m-1 shrink-0 rounded p-1 hover:bg-success/10"
              onClick={() => setCreatedName(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </AlertDescription>
        </Alert>
      )}
      {allowLogicalDataset ? (
        <Tabs value={mode} onValueChange={(value) => setMode(value as ViewMode)}>
          <TabsList variant="line" aria-label="数据集目录类型" className="mb-1">
            <TabsTrigger value="physical" className="px-2.5">
              物理数据集
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                {sources.length.toLocaleString()}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="logical" className="px-2.5">
              逻辑数据集
              <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                {logicalQuery.data?.total.toLocaleString() ?? "—"}
              </Badge>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="physical">{physicalPanel}</TabsContent>
          <TabsContent value="logical">{logicalPanel}</TabsContent>
        </Tabs>
      ) : (
        physicalPanel
      )}

      {cartOpen && (
        <SelectionBasketDialog
          selectedCount={selectedCount}
          sources={sources}
          cartPage={cartPage}
          onCartPageChange={setCartPage}
          cartPreview={cartPreview}
          onClose={() => setCartOpen(false)}
          onClear={clearSelection}
          onRemove={(battery) => toggleBattery(battery, false)}
          allowLogicalDataset={allowLogicalDataset}
          onSaveDataset={() => setCreateOpen(true)}
        />
      )}

      {createOpen && (
        <CreateDatasetDialog
          name={datasetName}
          onNameChange={setDatasetName}
          description={datasetDescription}
          onDescriptionChange={setDatasetDescription}
          selectedCount={selectedCount}
          selectionRows={selectionRows}
          sources={sources}
          isSyncing={isSyncing}
          pending={createDataset.isPending}
          error={createDataset.error}
          onClose={() => setCreateOpen(false)}
          onSubmit={() => createDataset.mutate()}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="删除逻辑数据集"
          description={
            <p>
              确定删除逻辑数据集“{deleteTarget.name}
              ”吗？成员清单会移除，原始电池文件不受影响。此操作无法撤销。
            </p>
          }
          confirmLabel="删除数据集"
          pending={deleteDataset.isPending}
          error={deleteDataset.error}
          onConfirm={() => deleteDataset.mutate(deleteTarget.id)}
          onClose={() => setDeleteTarget(null)}
        />
      )}

      {detail && <BatteryDetails id={detail} sources={sources} onClose={() => setDetail(null)} />}
      {datasetDetail && (
        <LogicalDatasetDetails
          id={datasetDetail}
          onClose={() => setDatasetDetail(null)}
          onCreateSplit={(id) => navigate(`/splits?create=1&logical_dataset_id=${encodeURIComponent(id)}`)}
        />
      )}
    </div>
  )
}
