const kept = 512 * 1024
// 终端颜色等控制序列不显示
const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g")

/**
 * 把新读到的内容接到终端内容之后。回车符之后的内容覆盖当前一行，
 * 进度条因此只保留最后一次刷新。上一次读取以回车符结尾时，由 overwrite 留给下一次处理。
 */
export function append(previous: string, chunk: string, overwrite: boolean) {
  // A carriage return may be the first half of a Windows newline, even across requests.
  const input = (overwrite ? `\r${chunk}` : chunk).replaceAll("\r\n", "\n")
  const pending = input.endsWith("\r")
  const body = pending ? input.slice(0, -1) : input
  let next: string
  if (body.includes("\r")) {
    const lines = body.split("\n")
    const prefix = lines[0]?.includes("\r") ? previous.slice(0, previous.lastIndexOf("\n") + 1) : previous
    next = prefix + lines.map((line) => line.slice(line.lastIndexOf("\r") + 1)).join("\n")
  } else next = previous + body
  return { text: next.length > kept ? next.slice(-kept) : next, overwrite: pending }
}

export const visible = (text: string) => text.replace(ansi, "")
