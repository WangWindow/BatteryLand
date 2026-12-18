import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { brotliCompressSync, constants } from "node:zlib"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  root: resolve(import.meta.dirname, "src/client"),
  plugins: [
    react(),
    {
      name: "batteryland:compress-assets",
      apply: "build",
      writeBundle(options) {
        if (!options.dir) return
        // Include the separately built Monaco workers.
        const assets = resolve(options.dir, "assets")
        for (const name of readdirSync(assets)) {
          if (!/\.(?:js|css|svg|ttf)$/.test(name)) continue
          const file = resolve(assets, name)
          const raw = readFileSync(file)
          if (raw.length < 4096) continue
          writeFileSync(`${file}.br`, brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }))
        }
      },
    },
  ],
  build: {
    outDir: resolve(import.meta.dirname, "build/client"),
    emptyOutDir: true,
    reportCompressedSize: false,
    target: "es2022",
  },
  worker: { format: "es" },
})
