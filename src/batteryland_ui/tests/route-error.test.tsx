import { fireEvent, render, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { RouteError } from "../src/app/route-error"

function Boom(): never {
  throw new Error("渲染爆炸了")
}

function Harness() {
  const router = createMemoryRouter(
    [
      { path: "/broken", element: <Boom />, errorElement: <RouteError /> },
      { path: "/data", element: <p>数据页</p> },
    ],
    { initialEntries: ["/broken"] },
  )
  return <RouterProvider router={router} />
}

describe("route error boundary", () => {
  it("shows a readable message with retry and a way back", () => {
    render(<Harness />)
    expect(screen.getByRole("heading", { name: "页面出现了一点问题" })).toBeInTheDocument()
    expect(screen.getByText("渲染爆炸了")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /重试/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole("link", { name: /返回数据页/ }))
    expect(screen.getByText("数据页")).toBeInTheDocument()
  })
})
