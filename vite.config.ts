import { resolve } from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  root: resolve(import.meta.dirname, "src/client"),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, "build/client"),
    emptyOutDir: true,
    reportCompressedSize: false,
    target: "es2022",
  },
  worker: { format: "es" },
})
