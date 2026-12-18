import { type Device, type Devices, deviceWarning, type Gpu } from "../../contracts/http/devices"
import { UserError } from "../errors"

export interface Card {
  uuid: string
  info: Gpu
}

interface Scan {
  cards: Card[]
  issue: string | null
}

function parseCard(line: string): Card[] {
  const [slot, uuid, name, total, free, busy] = line.split(",").map((part) => part.trim())
  if (
    !slot ||
    !/^\d+$/.test(slot) ||
    !uuid ||
    !/^GPU-[\da-f-]{36}$/i.test(uuid) ||
    !name ||
    !total ||
    !/^\d+$/.test(total) ||
    !free ||
    !/^\d+$/.test(free)
  )
    return []
  const utilization = busy && /^\d+$/.test(busy) ? Number(busy) : null
  const physical = Number(slot)
  return [
    {
      uuid,
      info: {
        index: physical,
        physical,
        name: name.slice(0, 120),
        freeMiB: Number(free),
        totalMiB: Number(total),
        utilization,
      },
    },
  ]
}

/** Preserve the launcher's visible order. Do not bypass invalid masks or expose other cards. */
function visible(physical: Card[]) {
  const mask = process.env.CUDA_VISIBLE_DEVICES
  if (mask === undefined) return physical
  const cards: Card[] = []
  for (const token of mask.split(",").map((part) => part.trim())) {
    const matching = physical.filter(
      ({ uuid, info }) =>
        token === String(info.physical) ||
        (/^GPU-[\da-f-]+$/i.test(token) && uuid.toLowerCase().startsWith(token.toLowerCase())),
    )
    const card = matching[0]
    if (!card || matching.length !== 1) break
    if (cards.some((c) => c.uuid === card.uuid)) return []
    cards.push({ uuid: card.uuid, info: { ...card.info, index: cards.length } })
  }
  return cards
}

async function scan(): Promise<Scan> {
  try {
    const child = Bun.spawn({
      cmd: [
        "nvidia-smi",
        "--query-gpu=index,uuid,name,memory.total,memory.free,utilization.gpu",
        "--format=csv,noheader,nounits",
      ],
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 4000,
    })
    const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
    if (code !== 0) throw new Error("GPU inventory failed")
    const cards = visible(output.split("\n").flatMap(parseCard))
    return { cards, issue: cards.length ? null : "未检测到可用的 NVIDIA 显卡，请检查显卡驱动和 CUDA_VISIBLE_DEVICES。" }
  } catch {
    return { cards: [], issue: "无法通过 nvidia-smi 检测 NVIDIA 显卡，请检查显卡和驱动。" }
  }
}

/** Driver metadata is advisory. It must not change visibility or choose the user's PyTorch wheel. */
async function driverInfo(): Promise<Pick<Devices, "driver" | "driverCuda">> {
  try {
    const child = Bun.spawn({
      cmd: ["nvidia-smi", "--version"],
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 4000,
    })
    const [exit, text] = await Promise.all([child.exited, new Response(child.stdout).text()])
    if (exit === 0)
      return {
        driver: /^(?:driver|kmd) version\s*:\s*(\d+(?:\.\d+)+)/im.exec(text)?.[1],
        driverCuda: /^cuda(?: umd)? version\s*:\s*(\d+(?:\.\d+)+)/im.exec(text)?.[1],
      }
  } catch {
    // Older drivers may only support the device query.
  }
  return {}
}

/** Select at dispatch time. Each child receives only its assigned UUID, always as cuda:0. */
export class DeviceInventory {
  private pending?: Promise<Scan>
  private driver?: ReturnType<typeof driverInfo>
  private refreshed = 0

  // Only a successful probe can admit a new CUDA job. Keep its UUID for already queued jobs.
  private inventory: Card[] = []

  async status(): Promise<Devices> {
    if (!this.pending || Date.now() - this.refreshed > 3000) {
      this.refreshed = Date.now()
      this.pending = scan()
    }
    const { cards, issue } = await this.pending
    if (cards.length) this.inventory = cards
    return { accelerator: "cuda", gpus: cards.map((card) => card.info), issue }
  }

  async requireGpu() {
    const issue = deviceWarning("auto", await this.status())
    if (issue || !this.inventory[0]) throw new UserError(issue || "未检测到可用的 NVIDIA 显卡。", 409)
    return this.inventory[0].uuid
  }

  async details(): Promise<Devices> {
    const devices = await this.status()
    if (!devices.gpus.length) return devices
    this.driver ??= driverInfo()
    return { ...devices, ...(await this.driver) }
  }

  available(reserved: Device[]) {
    return this.inventory
      .filter((card) => !reserved.includes(`cuda:${card.info.index}`))
      .sort(
        ({ info: a }, { info: b }) =>
          Number(b.freeMiB >= 1024) - Number(a.freeMiB >= 1024) ||
          (a.utilization ?? 100) - (b.utilization ?? 100) ||
          b.freeMiB - a.freeMiB,
      )
  }
}
