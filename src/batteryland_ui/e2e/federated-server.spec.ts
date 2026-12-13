import { expect, test } from "@playwright/test"
import { envelope } from "./fixtures"

const strategies = [
  { name: "fedavg", description: "按样本数加权平均客户端更新。" },
  { name: "fedprox", description: "本地训练时加入近端项。" },
]

type ServerState = "stopped" | "running"

function serverStatus(state: ServerState) {
  return {
    status: state,
    url: state === "running" ? "http://127.0.0.1:8317" : null,
    error: null,
    rooms: [],
    strategies,
  }
}

test("starts and stops the federated server from its page", async ({ page }) => {
  let state: ServerState = "stopped"
  const starts: number[] = []
  let stops = 0

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace("/api/v1", "")
    const method = request.method()
    if (method === "GET" && path === "/federated/server") {
      return route.fulfill(envelope(serverStatus(state)))
    }
    if (method === "POST" && path === "/federated/server/start") {
      starts.push(Date.now())
      state = "running"
      return route.fulfill(envelope(serverStatus(state), 202))
    }
    if (method === "POST" && path === "/federated/server/stop") {
      stops += 1
      state = "stopped"
      return route.fulfill(envelope(serverStatus(state), 202))
    }
    return route.fulfill({ status: 404, body: `Unmocked ${method} ${path}` })
  })

  await page.goto("/federated/server")
  await expect(page).toHaveTitle("服务端 · BatteryLand")
  await expect(page.getByRole("heading", { level: 1, name: "服务端" })).toBeVisible()
  await expect(
    page.getByText("建房间、下发全局模型、聚合各客户端的更新；由平台在本机启动和管理。"),
  ).toBeVisible()
  const activeNav = page.locator('nav[aria-label="主导航"] a[aria-current="page"]')
  await expect(activeNav).toHaveText(/服务端/)
  await expect(page.getByText("未启动", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "启动服务端" })).toBeEnabled()
  await expect(page.getByRole("button", { name: "停止服务端" })).toHaveCount(0)

  await page.getByRole("button", { name: "启动服务端" }).click()
  await expect(page.getByText("运行中", { exact: true })).toBeVisible()
  await expect(page.getByText("http://127.0.0.1:8317")).toBeVisible()
  await expect(page.getByRole("button", { name: "停止服务端" })).toBeEnabled()
  await expect(page.getByRole("button", { name: "启动服务端" })).toHaveCount(0)
  expect(starts).toHaveLength(1)

  await page.getByRole("button", { name: "停止服务端" }).click()
  await expect(page.getByText("未启动", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "启动服务端" })).toBeEnabled()
  await expect(page.getByRole("button", { name: "停止服务端" })).toHaveCount(0)
  expect(stops).toBe(1)

  await expect(page.getByText("fedavg")).toBeVisible()
  await expect(page.getByText("按样本数加权平均客户端更新。")).toBeVisible()
  await expect(page.getByText("策略在每个实验的房间设置里选择，建房时交给服务端执行。")).toBeVisible()
})
