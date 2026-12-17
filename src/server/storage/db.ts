import { Database } from "bun:sqlite"
import { join } from "node:path"
import initialSchema from "./migrations/001_library.sql" with { type: "text" }

/** Keep the exclusive reservation separate from the WAL used by actual queries. */
export function openStorage(stateDir: string) {
  const lock = new Database(join(stateDir, "instance.lock"))
  try {
    lock.run("PRAGMA busy_timeout = 0")
    lock.run("BEGIN EXCLUSIVE")
  } catch (cause) {
    lock.close()
    throw new Error("无法锁定数据目录。请检查目录权限，或使用已启动的 BatteryLand 实例。", { cause })
  }

  const db = new Database(join(stateDir, "batteryland.sqlite"), { create: true, strict: true })
  try {
    db.run("PRAGMA foreign_keys = ON")
    db.run("PRAGMA journal_mode = WAL")
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version
    if (version === 0) {
      db.transaction(() => {
        db.run(initialSchema)
        db.run("INSERT INTO instance VALUES (?)", [crypto.randomUUID()])
        db.run("PRAGMA user_version = 1")
      })()
    } else if (version !== 1) {
      throw new Error("当前数据库由较新版本创建，请使用对应版本的 BatteryLand。")
    }
    const instance = db.query<{ id: string }, []>("SELECT id FROM instance").get()?.id
    if (!instance) throw new Error("数据目录缺少实例标识，请核对数据盘及备份。")
    return {
      db,
      instance,
      close() {
        db.close()
        lock.close()
      },
    }
  } catch (error) {
    db.close()
    lock.close()
    throw error
  }
}
