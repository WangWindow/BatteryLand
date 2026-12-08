import { defineConfig, devices } from "@playwright/test"

// Several checkouts may run the suite side by side; PW_PORT keeps their servers apart.
const port = Number(process.env.PW_PORT ?? 4173)
const origin = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // A busy shared machine can starve browser and dev-server processes at the default worker count.
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: `bun run dev -- --port ${port} --strictPort`,
    url: origin,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
