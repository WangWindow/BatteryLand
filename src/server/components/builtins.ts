import type { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { type PlatformCatalog, platformDefinitions } from "../../contracts/compute/components/catalog"
import { bindingKey, type Registration } from "../../contracts/http/components"
import type { Config } from "../config"
import { fingerprint } from "../data/catalog"
import { UserError } from "../errors"

export function sha(source: string) {
  return new Bun.CryptoHasher("sha256").update(source).digest("hex")
}

interface Entry {
  item: Registration
  source: string
}
const catalogs = new WeakMap<Database, Map<string, Entry>>()

export function platformEntries(db: Database) {
  const entries = catalogs.get(db)
  if (!entries) throw new Error("DeepPlatform 目录尚未初始化。")
  return entries
}

/** DeepPlatform owns discovery. Both the release and a manual refresh provide the same manifest. */
function readCatalog(catalog: PlatformCatalog) {
  const entries = new Map<string, Entry>()
  for (const definition of platformDefinitions(catalog)) {
    const { filename, digest } = definition
    const binding = bindingKey(definition.scope, definition.type)
    if (entries.has(binding)) throw new UserError(`DeepPlatform 重复注册了 ${binding}。`, 409)
    const source = digest && catalog.sources?.[digest]
    if (!filename || !digest || !source || sha(source) !== digest)
      throw new UserError(`DeepPlatform 提供的 ${binding} 源码与清单不一致，请重新生成组件清单。`, 422)
    const item: Registration = {
      ...definition,
      filename,
      digest,
      key: fingerprint([binding, digest]),
      state: "enabled",
      origin: "builtin",
      updatedAt: null,
    }
    entries.set(binding, { item, source })
  }
  if (!entries.size) throw new UserError("DeepPlatform 未提供任何组件，请检查安装目录。", 422)
  return entries
}

export function loadPlatform(db: Database, config: Config) {
  const saved = db
    .query<{ catalog: string }, [string]>("SELECT catalog FROM platform_catalog WHERE build_id=?")
    .get(config.buildId)
  const raw = saved?.catalog ?? readFileSync(join(dirname(config.clientDir), "components.json"), "utf8")
  catalogs.set(db, readCatalog(JSON.parse(raw)))
}

export function syncPlatform(db: Database, buildId: string, catalog: PlatformCatalog) {
  const entries = readCatalog(catalog)
  const uploaded = db
    .query<{ binding: string }, []>("SELECT binding FROM component_states WHERE digest IS NOT NULL")
    .all()
  for (const { binding } of uploaded) {
    if (entries.has(binding)) throw new UserError(`DeepPlatform 与已上传的 ${binding} 重名，请先在平台中更名。`, 409)
  }
  db.transaction(() => {
    db.run("DELETE FROM platform_catalog")
    db.run("INSERT INTO platform_catalog(build_id,catalog) VALUES(?,?)", [buildId, JSON.stringify(catalog)])
  })()
  catalogs.set(db, entries)
  return entries.size
}
