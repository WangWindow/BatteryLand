import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { rm } from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import Ajv from "ajv"
import {
  environmentId,
  environmentName,
  type Purpose,
  type PythonEntry,
  purposes,
} from "../../contracts/http/environments"
import { UserError } from "../errors"
import { interpreter, venvPython } from "./interpreters"

export type RegisteredPython = Omit<PythonEntry, "available" | "canDeleteFiles"> & { root: string }

interface Registry {
  entries: RegisteredPython[]
  selected: Record<Purpose, string | null>
}

const filePath = { type: "string", minLength: 1, maxLength: 4096 }
const validate = new Ajv().compile<Registry>({
  type: "object",
  additionalProperties: false,
  required: ["entries", "selected"],
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "id", "path", "root", "python", "kind", "writable"],
        properties: {
          id: environmentId,
          name: environmentName,
          path: filePath,
          root: filePath,
          python: { type: "string" },
          kind: { enum: ["managed", "conda", "venv", "system"] },
          writable: { type: "boolean" },
        },
      },
    },
    selected: {
      type: "object",
      additionalProperties: false,
      required: purposes,
      properties: Object.fromEntries(purposes.map((key) => [key, { anyOf: [environmentId, { type: "null" }] }])),
    },
  },
})

export function newId() {
  return crypto.randomUUID().replaceAll("-", "")
}

function safeDirectory(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (realpathSync(root) !== root) throw new UserError("环境目录不能指向其他位置，请核对计算目录。", 409)
}

/** Absolute interpreter paths belong to this installation, not to exported experiments or library backups. */
export class RegistryStore {
  private readonly root: string
  private readonly file: string
  private data: Registry = { entries: [], selected: { reader: null, training: null } }
  readonly issue?: string

  constructor(workDir: string) {
    this.root = join(workDir, "environments")
    this.file = join(this.root, "registry.json")
    try {
      if (existsSync(this.root) && realpathSync(this.root) !== this.root) throw new Error()
      const info = lstatSync(this.file, { throwIfNoEntry: false })
      if (!info) return
      if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error()
      const data: unknown = JSON.parse(readFileSync(this.file, "utf8"))
      // 接入平台之前的版本为 ONNX 推理单独选择解释器；实验都在训练环境里运行之后不再需要
      if (data && typeof data === "object" && "selected" in data && data.selected && typeof data.selected === "object")
        delete (data.selected as Record<string, unknown>).inference
      if (
        !validate(data) ||
        data.entries.some((entry) => !isAbsolute(entry.path) || !isAbsolute(entry.root)) ||
        purposes.some((p) => data.selected[p] && !data.entries.some((item) => item.id === data.selected[p]))
      )
        throw new Error()
      this.data = data
    } catch {
      this.issue = "无法读取计算目录中的 environments/registry.json。请备份并检查该文件或目录权限，再重启服务。"
    }
  }

  get entries() {
    return this.data.entries
  }
  get selected() {
    return this.data.selected
  }

  find(id: string) {
    const entry = this.entries.find((item) => item.id === id)
    if (!entry) throw new UserError("环境未登记或已移除，请刷新列表。", 404)
    return entry
  }

  private save(data: Registry) {
    if (this.issue) throw new UserError(this.issue, 409)
    if (!validate(data)) throw new UserError("环境信息无效，请核对名称和解释器路径。")
    const file = `${this.file}.${newId()}`
    try {
      safeDirectory(this.root)
      writeFileSync(file, JSON.stringify(data), { flag: "wx", mode: 0o600 })
      renameSync(file, this.file)
      this.data = data
    } catch {
      rmSync(file, { force: true })
      throw new UserError("无法保存 Python 环境设置，请检查计算目录的磁盘空间和权限。", 503)
    }
  }

  name(input: string, except?: string) {
    const value = input.trim()
    if (!value) throw new UserError("请填写环境名称。")
    if (this.entries.some((item) => item.id !== except && item.name.toLowerCase() === value.toLowerCase()))
      throw new UserError("该环境名称已被使用。", 409)
    return value
  }

  add(entry: RegisteredPython) {
    const existing = this.entries.find((item) => !relative(item.root, entry.root))
    if (existing) throw new UserError(`这个解释器已登记为“${existing.name}”。`, 409)
    this.save({ ...this.data, entries: [...this.entries, entry] })
  }

  rename(id: string, value: string) {
    const current = this.find(id)
    const name = this.name(value, id)
    this.save({ ...this.data, entries: this.entries.map((item) => (item === current ? { ...item, name } : item)) })
  }

  assign(purpose: Purpose, id: string | null) {
    this.save({ ...this.data, selected: { ...this.selected, [purpose]: id } })
  }

  reserve(id: string) {
    safeDirectory(this.root)
    const path = join(this.root, id)
    mkdirSync(path, { mode: 0o700 })
    return path
  }

  markOwned(root: string, id: string) {
    writeFileSync(join(root, ".batteryland-env"), id, { flag: "wx", mode: 0o600 })
  }

  private owns(entry: RegisteredPython) {
    if (entry.kind !== "managed") return false
    try {
      const path = join(this.root, entry.id)
      const marker = join(path, ".batteryland-env")
      const info = lstatSync(marker)
      return (
        path === entry.root &&
        !relative(join(path, venvPython), entry.path) &&
        realpathSync(path) === path &&
        info.isFile() &&
        info.size === entry.id.length &&
        readFileSync(marker, "utf8") === entry.id
      )
    } catch {
      return false
    }
  }

  access(entry: RegisteredPython) {
    const path = interpreter(entry.path)
    const canDeleteFiles = this.owns(entry)
    const available = !!path && !relative(entry.path, path) && (entry.kind !== "managed" || canDeleteFiles)
    return { available, canDeleteFiles }
  }

  async remove(id: string, deleteFiles: boolean) {
    const entry = this.find(id)
    if (purposes.some((key) => this.selected[key] === id))
      throw new UserError("该环境仍在使用，请先切换或解除关联。", 409)
    const next = { ...this.data, entries: this.entries.filter((item) => item !== entry) }
    if (deleteFiles !== this.owns(entry))
      throw new UserError("目录或归属标记已改变，已保留所有文件。请刷新环境列表后重试。", 409)
    if (!deleteFiles) {
      this.save(next)
      return
    }
    const path = join(this.root, id)
    // Rename the owned directory before forgetting it. Never recursively delete a user-supplied path.
    const trash = join(this.root, `.remove-${newId()}`)
    renameSync(path, trash)
    try {
      this.save(next)
    } catch (error) {
      renameSync(trash, path)
      throw error
    }
    await rm(trash, { recursive: true, force: true, maxRetries: 3 })
  }
}
