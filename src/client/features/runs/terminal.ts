const kept = 512 * 1024
// 终端颜色等控制序列不显示
const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g")

/**
 * 把新读到的内容接到终端内容之后。回车符之后的内容覆盖当前一行，
 * 进度条因此只保留最后一次刷新。上一次读取以回车符结尾时，由 overwrite 留给下一次处理。
 */
export function append(previous: string, chunk: string, overwrite: boolean) {
  const parts = chunk.split("\r")
  let next = (overwrite ? previous.slice(0, previous.lastIndexOf("\n") + 1) : previous) + parts[0]
  for (const part of parts.slice(1)) next = next.slice(0, next.lastIndexOf("\n") + 1) + part
  return { text: next.length > kept ? next.slice(-kept) : next, overwrite: chunk.endsWith("\r") }
}

export const visible = (text: string) => text.replace(ansi, "")
