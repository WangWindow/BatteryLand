import type { Database } from "bun:sqlite"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { type Extensions, uploadScopes } from "../../contracts/http/components"
import registry from "../../deeplatform/core/register/register.py" with { type: "text" }
import hub from "../../deeplatform/core/register/registryhub.py" with { type: "text" }
import { sourceText } from "./catalog"

/** Stage only the referenced immutable versions and the real DeepPlatform registration API. */
export async function stageComponents(db: Database, dir: string, extensions?: Extensions, modelOnly = false) {
  if (!extensions) return
  const root = join(dir, "components")
  const modules = uploadScopes.flatMap((scope) => {
    const entry = extensions[scope]
    return entry && (!modelOnly || scope === "model") ? [{ scope, digest: entry.digest }] : []
  })
  if (!modules.length) return
  const api = join(root, "core", "register")
  await mkdir(api, { recursive: true, mode: 0o700 })
  const save = (file: string, data: string) => writeFile(file, data, { flag: "wx", mode: 0o600 })
  await Promise.all([
    save(join(api, "register.py"), registry),
    save(join(api, "registryhub.py"), hub),
    save(join(root, "core", "__init__.py"), ""),
    save(join(api, "__init__.py"), ""),
    ...modules.map(({ scope, digest }) => save(join(root, `${scope}.py`), sourceText(db, digest))),
  ])
}
