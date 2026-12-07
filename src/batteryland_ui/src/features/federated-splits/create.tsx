import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { ErrorNotice } from "@/components/common"
import { PageHeader } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { api } from "../../api/client"
import type { FederatedSplit, FederatedSplitPreview, Split } from "../../api/types"
import {
  buildBody,
  type FederatedField,
  type FederatedForm,
  type FederatedFormErrors,
  federatedMethods,
  fieldErrorsFromApi,
  generalApiMessages,
  methodHints,
  methodLabels,
  previewValid,
  validateForm,
} from "./model"
import { PreviewTable } from "./preview-table"

/** Dedicated create view: form on the left, a live preview that judges the partition on the right. */
export function FederatedSplitCreate({
  close,
  onCreated,
}: {
  close: () => void
  onCreated: (split: FederatedSplit) => void
}) {
  const client = useQueryClient()
  const baseSplits = useQuery({
    queryKey: ["splits"],
    queryFn: ({ signal }) => api.splits({ page_size: 200 }, signal),
  })
  const usable = useMemo(
    () => (baseSplits.data?.items ?? []).filter((split) => split.execution_ready),
    [baseSplits.data],
  )

  const [form, setForm] = useState<FederatedForm>({
    name: "",
    base_split_id: "",
    base_split_version: null,
    method: "random",
    client_count: "4",
    ratio: "0.5",
    alpha: "1",
    seed: "",
  })
  const set = (patch: Partial<FederatedForm>) => setForm((current) => ({ ...current, ...patch }))

  // An unnamed partition can still be previewed; a stable fallback seed keeps
  // repeated previews deterministic until the user types one.
  const seedFallback = useMemo(() => Math.floor(Math.random() * 2 ** 32), [])
  const [preview, setPreview] = useState<FederatedSplitPreview | null>(null)
  const [previewError, setPreviewError] = useState<unknown>(null)
  const [previewing, setPreviewing] = useState(false)
  const latest = useRef(0)

  useEffect(() => {
    if (!previewValid(form)) {
      latest.current += 1
      setPreviewing(false)
      setPreview(null)
      return
    }
    const token = ++latest.current
    setPreviewing(true)
    const timer = window.setTimeout(() => {
      api
        .previewFederatedSplit(buildBody(form, seedFallback))
        .then((data) => {
          if (latest.current === token) {
            setPreview(data)
            setPreviewError(null)
          }
        })
        .catch((error: unknown) => {
          if (latest.current === token) {
            setPreview(null)
            setPreviewError(error)
          }
        })
        .finally(() => {
          if (latest.current === token) setPreviewing(false)
        })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [form, seedFallback])

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>(null)
  const [submitted, setSubmitted] = useState(false)

  const apiFieldErrors: FederatedFormErrors = {
    ...fieldErrorsFromApi(previewError),
    ...fieldErrorsFromApi(saveError),
  }
  const errors: FederatedFormErrors = {
    ...validateForm(form, { requireName: false }),
    ...apiFieldErrors,
  }
  if (submitted && !form.name.trim()) errors.name ??= "请输入名称"
  const saveBlocked = Object.keys(errors).length > 0 || !form.name.trim()
  const generalMessages = [...generalApiMessages(previewError), ...generalApiMessages(saveError)]

  async function save() {
    setSubmitted(true)
    if (saveBlocked || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      const created = await api.createFederatedSplit(buildBody(form, seedFallback))
      client.invalidateQueries({ queryKey: ["federated-splits"] })
      onCreated(created)
    } catch (error: unknown) {
      setSaveError(error)
    } finally {
      setSaving(false)
    }
  }

  const fieldError = (key: FederatedField) => errors[key] && <FieldError>{errors[key]}</FieldError>

  return (
    <>
      <PageHeader
        title="新建联邦划分"
        actions={
          <Button variant="outline" onClick={close}>
            返回列表
          </Button>
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[380px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <Field data-invalid={errors.name ? true : undefined}>
            <FieldLabel htmlFor="fl-name">名称</FieldLabel>
            <Input
              id="fl-name"
              value={form.name}
              aria-invalid={Boolean(errors.name)}
              onChange={(event) => set({ name: event.target.value })}
            />
            {fieldError("name")}
          </Field>
          <Field>
            <FieldLabel htmlFor="fl-base">基础划分</FieldLabel>
            <NativeSelect
              id="fl-base"
              className="w-full"
              value={form.base_split_id}
              aria-invalid={Boolean(errors.base_split)}
              onChange={(event) => {
                const split = usable.find((item) => item.id === event.target.value)
                set({
                  base_split_id: split?.id ?? "",
                  base_split_version: split?.version ?? null,
                })
              }}
            >
              <NativeSelectOption value="">选择划分…</NativeSelectOption>
              {usable.map((split: Split) => (
                <NativeSelectOption key={split.id} value={split.id}>
                  {split.name} · v{split.version}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {fieldError("base_split")}
            {!baseSplits.isPending && !baseSplits.error && usable.length === 0 ? (
              <FieldDescription>
                还没有可运行的基础划分。请先在
                <Link to="/data?view=datasets" className="text-primary hover:underline">
                  电池与数据集
                </Link>
                保存一个可运行的划分。
              </FieldDescription>
            ) : (
              <FieldDescription>以一个现有划分的训练成员为底生成客户端。</FieldDescription>
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor="fl-method">生成方式</FieldLabel>
            <NativeSelect
              id="fl-method"
              className="w-full"
              value={form.method}
              onChange={(event) => set({ method: event.target.value as FederatedForm["method"] })}
            >
              {federatedMethods.map((method) => (
                <NativeSelectOption key={method} value={method}>
                  {methodLabels[method]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>{methodHints[form.method]}</FieldDescription>
          </Field>
          {(form.method === "random" || form.method === "dirichlet") && (
            <Field>
              <FieldLabel htmlFor="fl-clients">客户端数量</FieldLabel>
              <Input
                id="fl-clients"
                type="number"
                min={2}
                max={10000}
                step={1}
                value={form.client_count}
                aria-invalid={Boolean(errors.client_count)}
                onChange={(event) => set({ client_count: event.target.value })}
              />
              {fieldError("client_count")}
            </Field>
          )}
          {form.method === "by_dataset_ratio" && (
            <Field>
              <FieldLabel htmlFor="fl-ratio">保留比例</FieldLabel>
              <Input
                id="fl-ratio"
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={form.ratio}
                aria-invalid={Boolean(errors.ratio)}
                onChange={(event) => set({ ratio: event.target.value })}
              />
              {fieldError("ratio")}
              <FieldDescription>每个数据集留在自己名下的成员比例，0 到 1。</FieldDescription>
            </Field>
          )}
          {form.method === "dirichlet" && (
            <Field>
              <FieldLabel htmlFor="fl-alpha">Alpha</FieldLabel>
              <Input
                id="fl-alpha"
                type="number"
                min={0}
                step={0.1}
                value={form.alpha}
                aria-invalid={Boolean(errors.alpha)}
                onChange={(event) => set({ alpha: event.target.value })}
              />
              {fieldError("alpha")}
              <FieldDescription>越小客户端大小越悬殊。</FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="fl-seed">随机种子（可选）</FieldLabel>
            <Input
              id="fl-seed"
              type="number"
              min={0}
              step={1}
              placeholder="留空则随机"
              value={form.seed}
              aria-invalid={Boolean(errors.seed)}
              onChange={(event) => set({ seed: event.target.value })}
            />
            {fieldError("seed")}
          </Field>
          {generalMessages.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
              {generalMessages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => save()} disabled={saveBlocked || saving}>
              {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
              创建联邦划分
            </Button>
            <Button variant="outline" onClick={close} disabled={saving}>
              取消
            </Button>
          </div>
          <ErrorNotice error={baseSplits.error} />
        </div>
        <section aria-label="划分预览" aria-live="polite" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">预览</h2>
            {previewing && (
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
            )}
          </div>
          {preview ? (
            <div className={previewing ? "opacity-60 transition-opacity" : "transition-opacity"}>
              <PreviewTable preview={preview} />
            </div>
          ) : !form.base_split_id ? (
            <p className="text-sm text-muted-foreground">选择基础划分后即可预览。</p>
          ) : Object.keys(validateForm(form, { requireName: false })).length > 0 ? (
            <p className="text-sm text-muted-foreground">参数完整后自动刷新预览。</p>
          ) : previewError ? (
            <p className="text-sm text-destructive">
              {generalApiMessages(previewError)[0] ?? "预览失败，请调整参数后重试。"}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground tabular-nums">
            {form.seed.trim() ? `种子 ${form.seed.trim()}` : `留空随机，本次种子 ${seedFallback}`}
          </p>
        </section>
      </div>
    </>
  )
}
