import { Alert, Button, Modal, Select } from "antd"
import { Download } from "lucide-react"
import { useState } from "react"
import { scopeLabels } from "../../../contracts/compute/components/catalog"
import {
  maxSourceBytes,
  type Registration,
  type UploadComponent as Upload,
  type UploadScope,
  uploadScopes,
} from "../../../contracts/http/components"
import { download } from "../../ui/download"
import { samples } from "./samples"

interface Props {
  current?: Registration
  saving: boolean
  error: Error | null
  onCancel: () => void
  onSubmit: (input: Upload) => void
}

const interfaces: Record<UploadScope, string> = {
  model:
    "提供 PyTorch 模型，输入为 [批次, 循环, 3, 采样点]，返回每块电池的标准化 EOL（形状 B 或 B × 1）。迁移时支持全量微调。",
  loss: "返回可调用对象，以预测值和目标值为参数，返回损失张量。训练时对其取均值。",
  optimizers: "接收 model 和 lr，直接返回优化器，或提供无参数的 build() 方法返回优化器。",
  schedulers: "提供 build(optimizer, train_steps)，train_steps 为单轮批次数。每个批次后调用 step()。",
  hook: "提供 run(context, batch, loss)。context 包含 epoch 和 config，loss 为已分离的张量。",
}

export function UploadComponent({ current, saving, error, onCancel, onSubmit }: Props) {
  const [scope, setScope] = useState<UploadScope>(uploadScopes.find((k) => current?.scope === k) ?? "model")
  const [file, setFile] = useState<File>()
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState("")
  async function read() {
    if (!file || saving || reading) return
    if (!file.name.toLowerCase().endsWith(".py") || file.size > maxSourceBytes || !file.size)
      return setProblem("请选择 256 KiB 以内的非空 .py 文件。")
    setReading(true)
    try {
      const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      setProblem("")
      onSubmit({ scope, key: current?.key, source, filename: file.name })
    } catch {
      setProblem("无法读取文件，请确认文件内容为 UTF-8 编码。")
    } finally {
      setReading(false)
    }
  }
  return (
    <Modal
      open
      title={current ? `更新 ${current.type} 的源码` : "上传 Python 组件"}
      okText={current ? "登记新版本" : "解析并登记"}
      onOk={read}
      okButtonProps={{ disabled: !file }}
      confirmLoading={reading || saving}
      onCancel={onCancel}
      closable={!saving}
      cancelButtonProps={{ disabled: saving }}
    >
      <div className="component-row">
        <Select
          aria-label="上传组件类别"
          value={scope}
          disabled={!!current || saving}
          options={uploadScopes.map((value) => ({ value, label: `${scopeLabels[value]} · ${value}` }))}
          onChange={setScope}
        />
        <Button
          type="link"
          icon={<Download size={14} />}
          onClick={() => download(`${scope}_example.py`, samples[scope], "text/x-python")}
        >
          下载示例
        </Button>
      </div>
      <p>{interfaces[scope]}</p>
      <p>
        单个 UTF-8 文件，最多 256 KiB。用{" "}
        <code>
          @R.{scope}.register("{current?.type ?? "Name"}")
        </code>{" "}
        注册一个类或工厂函数。仅支持计算环境已有的依赖。
      </p>
      <input
        aria-label="组件源码"
        type="file"
        accept=".py"
        disabled={saving || reading}
        onChange={(e) => {
          setFile(e.target.files?.[0])
          setProblem("")
        }}
      />
      <p className="context">
        上传只解析声明，不执行代码。{current && "注册名需保持不变，使用此组件的实验需要重新确认版本。"}运行或导出时
        Python 代码具有服务器账户权限，请只使用可信源码。
      </p>
      {(problem || error) && <Alert type="error" title={problem || error?.message} />}
    </Modal>
  )
}
