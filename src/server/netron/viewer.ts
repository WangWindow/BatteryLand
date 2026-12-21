import { unzip } from "fflate"
import { UserError } from "../errors"

const directory = "/api/tools/netron/viewer/"
const types: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  json: "application/json",
  png: "image/png",
  ico: "image/x-icon",
}

export function viewerAsset(path: string) {
  return path.startsWith(directory) && /^[\w-]+\.(js|css|html|json|png|ico)$/.test(path.slice(directory.length))
}

// The frame gets no origin, storage, pop-ups or network access beyond the local viewer assets.
export function viewerPolicy(host: string) {
  const root = `http://${host}${directory}`
  return [
    "default-src 'none'",
    "frame-ancestors 'self'",
    "sandbox allow-scripts",
    "base-uri 'none'",
    "form-action 'none'",
    `script-src ${root}`,
    `style-src ${root} 'unsafe-inline'`,
    `connect-src ${root}`,
    `img-src ${root} data: blob:`,
    "font-src data:",
  ].join("; ")
}

// Use the installed viewer's file reader, without its URL loader, cookies or analytics.
// The containing workbench passes exactly one File through a private port.
const embedded = `
import { Host } from "./browser.js"
import { View } from "./view.js"

class EmbeddedHost extends Host {
  environment(name) {
    if (name === "serial") return true
    if (name === "menu") return false
    return super.environment(name)
  }
  view(view) { this._view = view }
  event() {}
  exception() {}
  openURL() {}
  message(text, alert, action) {
    if (alert) {
      this.failure = text
      return Promise.resolve()
    }
    return super.message(text, alert, action)
  }
  start() {
    document.getElementById("menu-button").style.display = "none"
    this._view.show("welcome spinner")
    const channel = new MessageChannel()
    channel.port1.onmessage = async ({data}) => {
      try {
        if (data instanceof File) await this._open(data, [data])
        channel.port1.postMessage(this.failure || "")
      } catch (error) {
        channel.port1.postMessage(error.message || "读取模型时出错。")
      } finally {
        channel.port1.onmessage = null
      }
    }
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.repeat) {
        channel.port1.postMessage({ type: "close" })
      }
    })
    window.parent.postMessage("batteryland:netron-ready", location.origin, [channel.port2])
  }
}
// Netron tries to focus the graph on every layout pass. Keep the workbench
// dialog in control until the user enters this sandbox by pointer or keyboard.
const target = document.getElementById("target")
target.focus = () => {}
const enableFocus = () => { delete target.focus }
target.addEventListener("focus", enableFocus, { once: true })
target.addEventListener("pointerdown", () => {
  enableFocus()
  target.focus({ preventScroll: true })
}, true)
document.addEventListener("keydown", enableFocus, { capture: true, once: true })
document.addEventListener("click", (event) => {
  if (event.target.closest("a")) event.preventDefault()
}, true)
new View(new EmbeddedHost()).start()
`

/** The verified wheel is a ZIP. Expand only the files requested by this model's viewer. */
export function viewerFiles(body: Uint8Array) {
  const cache = new Map<string, Promise<Blob>>()
  return (name: string) => {
    const existing = cache.get(name)
    if (existing) return existing
    const path = `netron/${name}`
    const asset = new Promise<Blob>((resolve, reject) => {
      unzip(body, { filter: (file) => file.name === path }, (error, files) => {
        if (error) return reject(new UserError("无法解压 Netron 预览资源，请重新安装。", 422))
        const bytes = files[path]
        if (!bytes) return reject(new UserError("未找到预览资源。", 404))
        resolve(new Blob([bytes]))
      })
    })
    cache.set(name, asset)
    return asset.catch((error) => {
      cache.delete(name)
      throw error
    })
  }
}

export async function serveViewer(files: ReturnType<typeof viewerFiles>, name: string) {
  if (!viewerAsset(directory + name) || name === "index.js") throw new UserError("未找到预览资源。", 404)
  const headers = { "Content-Type": types[name.slice(name.lastIndexOf(".") + 1)] }
  if (name === "embedded.js") return new Response(embedded, { headers })
  const file = await files(name)
  if (name === "index.html") {
    const html = (await file.text())
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
      .replace(
        '<script type="text/javascript" src="index.js"></script>',
        '<script type="module" src="embedded.js"></script>',
      )
    return new Response(html, { headers })
  }
  return new Response(file, { headers })
}
