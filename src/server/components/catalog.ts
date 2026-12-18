import type { Database } from "bun:sqlite"
import { parse } from "yaml"
import { record, scopes } from "../../contracts/compute/components/catalog"
import {
  bindingKey,
  type ComponentDetails,
  type ComponentState,
  type Declaration,
  type Registration,
  type UploadComponent,
} from "../../contracts/http/components"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"
import { builtinSources, builtins, sha } from "./builtins"

type Stored = {
  binding: string
  digest: string | null
  state: ComponentState
  updatedAt: number
  filename: string
  declaration: string
}
export function registry(db: Database): Registration[] {
  const entries = new Map(builtins.map((c) => [bindingKey(c.scope, c.type), c]))
  const rows = db
    .query<Stored, []>(`SELECT binding,w.digest,state,updated_at AS updatedAt,filename,declaration
   FROM component_states w LEFT JOIN component_sources s ON s.digest=w.digest ORDER BY binding`)
    .all()
  for (const { binding, state, digest, updatedAt, filename, declaration } of rows) {
    const definition = digest
      ? { ...(JSON.parse(declaration) as Declaration), digest, filename, origin: "uploaded" as const }
      : entries.get(binding)
    if (!definition) continue
    const key = fingerprint([binding, state, definition.digest, updatedAt])
    entries.set(binding, { ...definition, state, updatedAt, key })
  }
  return [...entries.values()]
}

function requireEntry(db: Database, binding: string) {
  const entry = registry(db).find((c) => bindingKey(c.scope, c.type) === binding)
  if (!entry) throw new UserError("组件不存在，请刷新组件库。", 404)
  return entry
}

export function sourceText(db: Database, digest: string) {
  const code = db
    .query<{ source: string }, [string]>("SELECT source FROM component_sources WHERE digest=?")
    .get(digest)?.source
  if (!code || sha(code) !== digest) throw new UserError("缺少与提交记录一致的组件源码。", 409)
  return code
}

export function references(yaml: string) {
  const keys = new Set<string>()
  try {
    const raw: unknown = parse(yaml, { maxAliasCount: 0 })
    if (!record(raw)) return keys
    for (const [key, value] of Object.entries(raw)) {
      if (!scopes.some((scope) => scope === key.toLowerCase())) continue
      for (const v of Array.isArray(value) ? value : [value]) {
        if (record(v) && typeof v.type === "string") keys.add(bindingKey(key, v.type))
      }
    }
    if (typeof raw.model === "string") keys.add(bindingKey("model", raw.model))
  } catch {
    // A historic, unsupported document still belongs in experiment history.
  }
  return keys
}

export function componentDetail(db: Database, binding: string, revision?: string): ComponentDetails {
  const item = requireEntry(db, binding)
  const dependencies = db
    .query<{ id: string; name: string; yaml: string }, []>(
      "SELECT id,name,yaml FROM experiments ORDER BY updated_at DESC",
    )
    .all()
    .filter((e) => references(e.yaml).has(binding))
    .map(({ id, name }) => ({ id, name }))
  const versions = db
    .query<ComponentDetails["versions"][number], [string, string]>(
      `SELECT digest,created_at AS updatedAt,filename FROM component_sources WHERE json_extract(declaration,'$.scope')=?
      AND json_extract(declaration,'$.type')=? COLLATE NOCASE ORDER BY created_at DESC`,
    )
    .all(item.scope, item.type)
  if (revision && revision !== item.digest && !versions.some((v) => v.digest === revision))
    throw new UserError("没有找到该版本的组件。", 404)
  const source = item.origin === "builtin" ? builtinSources.get(binding) : sourceText(db, revision ?? item.digest)
  if (source === undefined) throw new UserError("未找到对应的内置组件代码。", 404)
  return { ...item, versions, source, references: dependencies }
}

function update(db: Database, binding: string, state: ComponentState, digest: string | null) {
  db.run(
    `INSERT INTO component_states(binding,state,digest,updated_at) VALUES(?,?,?,?)
   ON CONFLICT(binding) DO UPDATE SET state=excluded.state,digest=excluded.digest,updated_at=excluded.updated_at`,
    [binding, state, digest, Date.now()],
  )
  return requireEntry(db, binding)
}

export function register(db: Database, info: Declaration, upload: UploadComponent) {
  if (info.scope !== upload.scope) throw new UserError(`声明类别为 ${info.scope}，与所选类别不一致。`, 422)
  const binding = bindingKey(info.scope, info.type)
  const current = registry(db).find((c) => bindingKey(c.scope, c.type) === binding)
  if (current?.origin === "builtin") throw new UserError("与内置组件同名，请修改注册名。", 409)
  if (current?.key !== upload.key)
    throw new UserError(
      upload.key ? "组件已变更或注册名不匹配，请重新载入。" : "已登记同名组件，请从详情更新源码。",
      409,
    )
  const digest = sha(upload.source)
  db.run("INSERT OR IGNORE INTO component_sources VALUES(?,?,?,?,?)", [
    digest,
    upload.filename,
    upload.source,
    JSON.stringify(info),
    Date.now(),
  ])
  return update(db, binding, current?.state ?? "enabled", digest)
}

export function setState(db: Database, binding: string, key: string, state: ComponentState) {
  const current = requireEntry(db, binding)
  if (key !== current.key) throw new UserError("组件已变化，请重新载入。", 409)
  return update(db, binding, state, current.origin === "uploaded" ? current.digest : null)
}
