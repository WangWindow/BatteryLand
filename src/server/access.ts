import { randomBytes } from "node:crypto"
import { basicAuth } from "hono/basic-auth"

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** One optional wildcard in the first DNS label. The port belongs to the origin. */
function allowedHost(value: string) {
  const input = value
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/$/, "")
  const [name = "", port, extra] = input.split(":")
  const labels = name.replace("*", "x").split(".")
  if (
    name.length > 253 ||
    labels.length < 2 ||
    !labels.every((part) => label.test(part)) ||
    !/^[a-z]{2,63}$/.test(labels.at(-1) ?? "") ||
    name.indexOf("*") > name.indexOf(".") ||
    (name.startsWith("*.") && labels.length < 3) ||
    extra !== undefined ||
    (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535))
  ) {
    throw new Error("请用 --allow 指定 HTTPS 域名，可附端口。仅最左一段允许一个 * 通配符。")
  }
  const host = port === "443" ? name : input
  const [first = "", ...rest] = host.split(".")
  const [prefix = "", suffix] = first.split("*")
  const tail = `.${rest.join(".")}`
  return {
    host,
    matches(candidate: string) {
      if (suffix === undefined) return candidate === host
      if (!candidate.endsWith(tail)) return false
      const part = candidate.slice(0, -tail.length)
      return (
        label.test(part) &&
        part.length >= prefix.length + suffix.length &&
        part.startsWith(prefix) &&
        part.endsWith(suffix)
      )
    },
  }
}

export function proxyAccess(origins: string[]) {
  if (!origins.length) return
  const rules = origins.map(allowedHost)
  const username = "batteryland"
  const password = randomBytes(18).toString("base64url")
  return {
    accepts: (host: string) => rules.some((rule) => rule.matches(host)),
    authenticate: basicAuth({ username, password, realm: "BatteryLand" }),
    announce() {
      console.log("允许的 HTTPS 入口 ", rules.map(({ host }) => `https://${host}`).join(" · "))
      console.log(`本次登录  用户名 ${username}  密码 ${password}`)
    },
  }
}
