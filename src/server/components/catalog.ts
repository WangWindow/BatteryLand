import type { Database } from "bun:sqlite"
import { parse } from "yaml"
import { record } from "../../contracts/compute/components/catalog"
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
import { platformEntries, sha } from "./builtins"

type Stored = {
  binding: string
  digest: string | null
  state: ComponentState
  updatedAt: number
  filename: string
  declaration: string
}
export function registry(db: Database): Registration[] {
  const entries = new Map([...platformEntries(db)].map(([key, value]) => [key, value.item]))
  const rows = db
    .query<Stored, []>(`SELECT w.binding,w.digest,w.state,w.updated_at AS updatedAt,s.filename,d.declaration
   FROM component_states w LEFT JOIN component_sources s ON s.digest=w.digest
   LEFT JOIN component_declarations d ON d.digest=w.digest AND d.binding=w.binding ORDER BY w.binding`)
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
      if (key.toLowerCase() === "mate") continue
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
    .query<ComponentDetails["versions"][number], [string]>(
      `SELECT s.digest,s.created_at AS updatedAt,s.filename FROM component_sources s
       JOIN component_declarations d ON d.digest=s.digest WHERE d.binding=? ORDER BY s.created_at DESC`,
    )
    .all(binding)
  if (revision && revision !== item.digest && !versions.some((v) => v.digest === revision))
    throw new UserError("没有找到该版本的组件。", 404)
  const source =
    item.origin === "builtin" ? platformEntries(db).get(binding)?.source : sourceText(db, revision ?? item.digest)
  const members = registry(db)
    .filter((other) => other.origin === item.origin && other.digest === item.digest)
    .map((other) => other.type)
  if (source === undefined) throw new UserError("未找到对应的内置组件代码。", 404)
  return { ...item, versions, source, members, references: dependencies }
}

function update(db: Database, binding: string, state: ComponentState, digest: string | null) {
  db.run(
    `INSERT INTO component_states(binding,state,digest,updated_at) VALUES(?,?,?,?)
   ON CONFLICT(binding) DO UPDATE SET state=excluded.state,digest=excluded.digest,updated_at=excluded.updated_at`,
    [binding, state, digest, Date.now()],
  )
}

/** Rebuild active declarations with the current provider without importing the uploaded modules. */
export async function syncUploaded(db: Database, inspect: (source: string) => Promise<Declaration[]>) {
  const uploaded = registry(db).filter((c) => c.origin === "uploaded" && c.state !== "deleted")
  const modules = new Map<string, Declaration[]>()
  for (const { digest } of uploaded) {
    if (modules.has(digest)) continue
    const source = sourceText(db, digest)
    try {
      modules.set(digest, await inspect(source))
    } catch (error) {
      if (!(error instanceof UserError) || error.status !== 422) throw error
      modules.set(digest, [])
    }
  }
  const missing: string[] = []
  db.transaction(() => {
    for (const { scope, type, digest } of uploaded) {
      const binding = bindingKey(scope, type)
      const info = modules.get(digest)?.find((c) => bindingKey(c.scope, c.type) === binding)
      if (!info?.schema) {
        missing.push(type)
        continue
      }
      db.run("UPDATE component_declarations SET declaration=?1 WHERE binding=?2 AND digest=?3 AND declaration<>?1", [
        JSON.stringify(info),
        binding,
        digest,
      ])
    }
  })()
  return missing
}

/** A module is versioned atomically. Enabling and disabling apply to individual registrations. */
export function register(db: Database, declarations: Declaration[], upload: UploadComponent) {
  const first = declarations[0]
  if (!first) throw new UserError("未找到组件注册声明。", 422)
  if (upload.scope && first.scope !== upload.scope.toLowerCase())
    throw new UserError(`声明类别为 ${first.scope}，与所选类别不一致。`, 422)
  const incoming = new Map(declarations.map((info) => [bindingKey(info.scope, info.type), info]))
  const entries = registry(db)
  const current = upload.key ? entries.find((item) => item.key === upload.key) : undefined
  if (upload.key && current?.origin !== "uploaded") throw new UserError("组件已变更，请重新载入。", 409)
  const previous = new Map<string, ComponentState>()
  for (const entry of entries) {
    const binding = bindingKey(entry.scope, entry.type)
    if (entry.origin === "uploaded" && entry.digest === current?.digest) {
      previous.set(binding, entry.state)
    } else if (incoming.has(binding)) {
      throw new UserError(`${entry.scope}/${entry.type} 已登记，请更换注册名或从该组件详情更新源码。`, 409)
    }
  }
  if (current && (previous.size !== incoming.size || [...previous.keys()].some((key) => !incoming.has(key))))
    throw new UserError(`更新时请保留原文件的注册项 ${[...previous.keys()].join("、")}。新类型可单独上传。`, 409)
  const digest = sha(upload.source)
  if (current?.digest === digest && current.schema) return current
  db.run("INSERT OR IGNORE INTO component_sources(digest,filename,source,created_at) VALUES(?,?,?,?)", [
    digest,
    upload.filename,
    upload.source,
    Date.now(),
  ])
  for (const [binding, info] of incoming) {
    db.run(
      `INSERT INTO component_declarations(binding,digest,declaration) VALUES(?,?,?)
      ON CONFLICT(binding,digest) DO UPDATE SET declaration=excluded.declaration`,
      [binding, digest, JSON.stringify(info)],
    )
    update(db, binding, previous.get(binding) ?? "enabled", digest)
  }
  const target = current ?? first
  return requireEntry(db, bindingKey(target.scope, target.type))
}

export function setState(db: Database, binding: string, key: string, state: ComponentState) {
  const current = requireEntry(db, binding)
  if (key !== current.key) throw new UserError("组件已变化，请重新载入。", 409)
  update(db, binding, state, current.origin === "uploaded" ? current.digest : null)
  return requireEntry(db, binding)
}
