import { makeZip } from "client-zip"
import { Hono } from "hono"
import { Guide } from "../docs/library"
import { UserError } from "./errors"

export function guideRoutes(directory: string) {
  const guide = new Guide(directory)
  const router = new Hono()
  router.onError((error, c) => {
    const message = "code" in error ? "请确认 docs 目录存在且可读。" : error.message
    return c.json({ message }, error instanceof UserError ? error.status : 422)
  })
  router.get("/pages", (c) => c.json(guide.index(c.req.query("text") === "1")))
  router.get("/article", (c) => {
    const tree = guide.read(c.req.query("id") ?? "")
    if (!tree) throw new UserError("文档已删除，请在目录中选择其他章节。", 404)
    return c.json(tree)
  })
  router.get("/image", (c) => {
    const file = guide.image(c.req.query("file") ?? "")
    if (!file) return c.notFound()
    return new Response(Bun.file(file))
  })
  router.get("/", (c) => c.json(Bun.markdown.html(guide.manual(), { noHtmlBlocks: true, noHtmlSpans: true })))
  router.get("/manual.zip", () => {
    const { text, images } = guide.offline()
    const entries = Array.from(images, ([name, path]) => ({ name: `docs/${name}`, input: Bun.file(path) }))
    return new Response(makeZip([{ name: "README.md", input: text }, ...entries], { compress: true }), {
      headers: {
        "Content-Disposition": "attachment; filename=BatteryLand-manual.zip",
        "Content-Type": "application/zip",
      },
    })
  })
  router.get(
    "/README.md",
    () =>
      new Response(guide.manual(), {
        headers: {
          "Content-Disposition": "attachment; filename=README.md",
          "Content-Type": "text/markdown; charset=utf-8",
        },
      }),
  )
  return router
}
