import type { Database } from "bun:sqlite"

/** 划分在实验配置 datafactory.params.dataset 中使用的名称：数据集名、版本号和划分号。 */
export function bindingSlug(name: string) {
  return name.replace(/[^\p{L}\p{N}_.-]+/gu, "_").replace(/^[._-]+|[._-]+$/gu, "") || "dataset"
}

/** 按配置 datafactory.params.dataset 中的名称查找未删除的划分。 */
export function bindingLookup(db: Database) {
  return db.query<{ id: string; versionId: string; split: number; dataset: string }, [string]>(
    `SELECT s.id,s.version_id AS versionId,s.version AS split,d.name AS dataset FROM split_versions s
      JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id
      WHERE s.binding=? AND s.removed=0`,
  )
}

/** 名称取自创建时的数据集名，之后不再改变。不同数据集得到相同前缀时追加序号。 */
export function nextBinding(db: Database, dataset: string, version: number, split: number) {
  const base = `${bindingSlug(dataset)}-version${version}-split${split}`
  const taken = db.query("SELECT 1 FROM split_versions WHERE binding=? COLLATE NOCASE")
  let binding = base
  for (let n = 2; taken.get(binding); n++) binding = `${base}-${n}`
  return binding
}
