import type { Database } from "bun:sqlite"
import Ajv from "ajv"
import { type CellProfile, profileSchema } from "../../contracts/compute/signals"
import { capacityBand } from "../../contracts/http/catalog"
import { UserError } from "../errors"
import { normalizedId } from "./identity"
import { saveObservations } from "./observations"

const validProfile = new Ajv().compile<CellProfile>(profileSchema)
export const catalogJoin = `files f
  LEFT JOIN file_reviews r ON r.file_id=f.id
  LEFT JOIN cell_profiles p ON p.digest=r.digest`

const chemistry = new Map([
  ["LIFEPO4", "LFP"],
  ["LFP", "LFP"],
  ["LICOO2", "LCO"],
  ["LCO", "LCO"],
  ["NMC", "NMC"],
  ["NCM", "NMC"],
  ["LIMN2O4", "LMO"],
  ["LMO", "LMO"],
  ["ZINC", "Zinc"],
  ["UNKNOWN", "未知"],
  ["N/A", "未知"],
  ["LICOO2+LINI0.4CO0.4MN0.2O2", "LCO + NMC"],
])

/** Classify explicit names and recorded oxide formulas, retaining the original recipe in metadata. */
export function materialFamily(raw: string | null) {
  if (!raw) return "未知"
  const key = raw.normalize("NFKC").replace(/\s+/g, "").toUpperCase()
  if (/^(?:NMC|NCM)(?:[_-]?\d{3})?$/.test(key)) return "NMC"
  if (key === "NCA" || key.endsWith("(NCA)")) return "NCA"
  if (/^LI[\d.]*NI[\d.]+(?:MN[\d.]+CO[\d.]+|CO[\d.]+MN[\d.]+)O2$/.test(key)) return "NMC"
  if (/^LI[\d.]*NI[\d.]+CO[\d.]+AL[\d.]+O2$/.test(key)) return "NCA"
  return chemistry.get(key) ?? raw
}

export function fingerprint(data: unknown) {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(data)).digest("hex")
}

export function profileExists(db: Database, digest: string) {
  return Boolean(
    db
      .query(
        "SELECT 1 FROM cell_observations JOIN cell_profiles USING(digest) WHERE digest=? AND json_type(quality,'$.stats')='object'",
      )
      .get(digest),
  )
}

/** Associate a path only after its fingerprint and content have both been verified. */
export function saveProfile(db: Database, id: string, digest: string, input?: unknown) {
  db.transaction(() => {
    if (input !== undefined) {
      if (
        !validProfile(input) ||
        (input.quality.numberPrefix?.length ?? 0) > input.quality.cycles ||
        input.quality.issues.some(
          (item) =>
            item.count > input.quality.cycles || item.positions.some((position) => position >= input.quality.cycles),
        )
      ) {
        throw new UserError("检查结果格式异常，请核对计算环境。", 503)
      }
      const { metadata: m, quality: q } = input
      const material = materialFamily(m.cathode)
      db.run(
        `INSERT INTO cell_profiles (digest,cell_key,material,form,nominal_ah,capacity_band,temperature_min,
        temperature_max,issue_count,metadata,quality) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(digest) DO UPDATE SET quality=excluded.quality, issue_count=excluded.issue_count,
          temperature_min=excluded.temperature_min,temperature_max=excluded.temperature_max
        WHERE json_type(cell_profiles.quality,'$.stats') IS NULL AND json_type(excluded.quality,'$.stats')='object'`,
        [
          digest,
          normalizedId(m.cellId),
          material,
          normalizedId(m.formFactor) ?? "未知",
          m.nominalAh,
          capacityBand(m.nominalAh),
          q.temperatureMin,
          q.temperatureMax,
          q.issues.length,
          JSON.stringify(m),
          JSON.stringify(q),
        ],
      )
      if (input.audit && input.trajectory) {
        saveObservations(db, digest, input.audit, input.trajectory, q.cycles)
      }
    }
    db.run(
      `INSERT INTO file_reviews(file_id,digest,checked_at) VALUES(?,?,?)
      ON CONFLICT(file_id) DO UPDATE SET digest=excluded.digest,error=NULL,checked_at=excluded.checked_at`,
      [id, digest, Date.now()],
    )
  })()
}

export function saveFailure(db: Database, id: string, message: string) {
  db.run(
    `INSERT INTO file_reviews(file_id,error,checked_at)
    SELECT id,?,? FROM files WHERE id=?
    ON CONFLICT(file_id) DO UPDATE SET digest=NULL,error=excluded.error,checked_at=excluded.checked_at`,
    [message, Date.now(), id],
  )
}

export function pruneProfiles(db: Database) {
  db.run(`DELETE FROM cell_profiles WHERE
    NOT EXISTS(SELECT 1 FROM file_reviews WHERE digest=cell_profiles.digest) AND
    NOT EXISTS(SELECT 1 FROM dataset_members WHERE digest=cell_profiles.digest)`)
}
