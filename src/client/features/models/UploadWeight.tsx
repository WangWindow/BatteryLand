import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, Form, Input, InputNumber, Modal, Select } from "antd"
import { FileUp } from "lucide-react"
import { useRef, useState } from "react"
import { models, numberFields } from "../../../contracts/http/experiments"
import { maxModelBytes } from "../../../contracts/http/models"
import type { SourceModel } from "../../../contracts/http/transfer"
import {
  type Architecture,
  architectureKeys,
  type UploadWeight as Spec,
  weightFileHint,
  weightFormat,
  weightFormats,
} from "../../../contracts/http/weights"
import { request } from "../../api/http"
import { useEnvironmentNotice } from "../../ui/EnvironmentNotice"
import { size } from "../../ui/format"
import { sourcesQuery } from "../transfer/queries"
import { ScaleInput } from "./LabelScale"
import { refreshWeights, weightKey } from "./queries"

const defaults = Object.fromEntries(architectureKeys.map((k) => [k, numberFields[k].initial]))
function fields(config: Architecture) {
  return { model: config.model, ...Object.fromEntries(architectureKeys.map((key) => [key, config[key]])) }
}

function NewWeight({ file, onSelect, close }: { file: File; onSelect: (id: string) => void; close: () => void }) {
  const environment = useEnvironmentNotice(
    "training",
    close,
    true,
    weightFormat(file.name) === "safetensors" ? "weights" : undefined,
  )
  const [form] = Form.useForm<Spec>()
  const [trusted, setTrusted] = useState(false)
  const normalization = Form.useWatch("normalization", form)
  const model = Form.useWatch(["architecture", "model"], form)
  const source = Form.useWatch("origin", form)
  const sources = useQuery(sourcesQuery)
  const built = sources.data?.filter((s) => !s.external && !s.config.extensions?.model) ?? []
  const cache = useQueryClient()
  const submit = useMutation({
    mutationFn: (spec: Spec) => {
      const body = new FormData()
      body.append("file", file)
      body.append(
        "spec",
        JSON.stringify({
          ...spec,
          origin: spec.origin || undefined,
          note: spec.note ?? "",
          architecture: { ...defaults, ...spec.architecture },
        }),
      )
      return request<SourceModel>("weights", { method: "POST", headers: { "X-BatteryLand-Trusted": "yes" }, body })
    },
    onSuccess: async (item) => {
      await refreshWeights(cache)
      onSelect(weightKey(item.id))
      close()
    },
  })
  return (
    <Modal
      open
      title="上传模型权重"
      width={700}
      onCancel={() => !submit.isPending && close()}
      okText="上传并检查"
      cancelText="取消"
      okButtonProps={{ disabled: environment.blocked || !trusted }}
      confirmLoading={submit.isPending}
      onOk={() => form.submit()}
    >
      {environment.notice}
      <p className="context">
        {file.name} · {size(file.size)} · 将在分配的 NVIDIA 显卡上检查参数与一次前向输出。
      </p>
      <Form<Spec>
        form={form}
        layout="vertical"
        onFinish={(spec) => submit.mutate(spec)}
        className="weight-form"
        initialValues={{
          name: file.name.slice(0, file.name.lastIndexOf(".")).slice(0, 80),
          architecture: { model: models[0], ...defaults },
          normalization: file.name.toLowerCase().endsWith(".npz") ? "embedded" : "scaled",
        }}
      >
        <div className="weight-fields">
          <Form.Item name="name" label="权重名称" rules={[{ required: true, whitespace: true, message: "请输入名称" }]}>
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="origin" label="来源运行" tooltip="关联一份已有的基线运行，复用其模型参数及数据重叠检查。">
            <Select
              allowClear
              placeholder="外部权重"
              loading={sources.isLoading}
              showSearch={{ optionFilterProp: "label" }}
              options={built.map((s) => ({ value: s.id, label: `R${s.number} · ${s.name}` }))}
              onChange={(id) => {
                const found = built.find((m) => m.id === id)
                if (found) form.setFieldValue("architecture", fields(found.config))
                form.setFieldsValue({ mean: undefined, scale: undefined })
              }}
            />
          </Form.Item>
          <Form.Item name={["architecture", "model"]} label="模型组件" rules={[{ required: true }]}>
            <Select disabled={!!source} options={models.map((value) => ({ value, label: value }))} />
          </Form.Item>
          <Form.Item name="normalization" label="寿命标签缩放">
            <Select
              options={[
                { value: "embedded", label: "从权重读取 mean 和 scale" },
                { value: "scaled", label: "录入或复制均值与标准差" },
                { value: "identity", label: "模型直接输出寿命圈数" },
                { value: "finetune", label: "缺少缩放参数，仅用于微调" },
              ]}
            />
          </Form.Item>
          {normalization === "scaled" && (
            <>
              <Form.Item
                name="mean"
                label="标签均值"
                preserve={false}
                rules={[{ required: true, message: "请填写均值" }]}
              >
                <InputNumber min={-1e9} max={1e9} />
              </Form.Item>
              <Form.Item
                name="scale"
                label="标签标准差"
                preserve={false}
                rules={[{ required: true, message: "请填写正数" }]}
              >
                <InputNumber min={1e-12} max={1e9} />
              </Form.Item>
            </>
          )}
        </div>
        {normalization === "scaled" && (
          <ScaleInput source={built.find((s) => s.id === source)} onApply={(values) => form.setFieldsValue(values)} />
        )}
        <p className="context">
          输入为 [批次, 循环记录数, 3, 每圈采样点]，三个通道依次为归一化电压、倍率、相对容量。请按原训练参数填写。
        </p>
        <div className="weight-fields layout-shape">
          {architectureKeys.map((key) => {
            const item = numberFields[key]
            return (
              <Form.Item
                key={key}
                hidden={key === "attention_heads" && model !== "CPTransformer"}
                name={["architecture", key]}
                label={item.label}
                rules={[{ required: true, message: "请填写参数" }]}
              >
                <InputNumber
                  disabled={!!source}
                  min={item.min}
                  max={item.max}
                  step={item.step}
                  precision={key === "dropout" ? 4 : 0}
                />
              </Form.Item>
            )
          })}
        </div>
        {model === "CPTransformer" && (
          <p className="context">
            DeepPlatform 的 CPTransformer 需使用 ReLU 和完整的观测窗口。请核对注意力头数，单凭权重形状无法确定此参数。
          </p>
        )}
        <Form.Item name="note" label="说明">
          <Input.TextArea rows={2} maxLength={2000} placeholder="数据来源、训练方法或使用限制" />
        </Form.Item>
      </Form>
      <Checkbox checked={trusted} onChange={(e) => setTrusted(e.target.checked)}>
        我已核对文件来源和输入预处理方式
      </Checkbox>
      {submit.error && <Alert type="error" title={submit.error.message} />}
    </Modal>
  )
}

export function UploadWeight({ onSelect }: { onSelect: (id: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const { message } = App.useApp()
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={weightFormats.map((type) => `.${type}`).join(",")}
        hidden
        onChange={(e) => {
          const next = e.target.files?.[0]
          e.target.value = ""
          if (!next) return
          if (!next.size || next.size > maxModelBytes || !weightFormat(next.name)) {
            message.error(weightFileHint)
            return
          }
          setFile(next)
        }}
      />
      <Button icon={<FileUp size={15} />} onClick={() => input.current?.click()}>
        上传权重
      </Button>
      {file && <NewWeight file={file} close={() => setFile(undefined)} onSelect={onSelect} />}
    </>
  )
}
