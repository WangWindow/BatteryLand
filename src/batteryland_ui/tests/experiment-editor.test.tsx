import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ElementType, ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "../src/api/client"
import type { Validation } from "../src/api/types"
import ExperimentEditorPage from "../src/pages/experiment-editor"

vi.mock("@primer/react", () => {
  const FormControl = Object.assign(({ children }: { children: ReactNode }) => <div>{children}</div>, {
    Label: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  })
  const Select = Object.assign(
    (props: React.SelectHTMLAttributes<HTMLSelectElement>) => <select {...props} />,
    { Option: (props: React.OptionHTMLAttributes<HTMLOptionElement>) => <option {...props} /> },
  )
  return {
    Button: ({
      as: Component = "button",
      children,
      leadingVisual: _leadingVisual,
      ...props
    }: { as?: ElementType; children?: ReactNode; leadingVisual?: unknown } & Record<string, unknown>) => (
      <Component {...props}>{children}</Component>
    ),
    Checkbox: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input type="checkbox" {...props} />,
    Dialog: Object.assign(({ children }: { children: ReactNode }) => <div>{children}</div>, {
      Body: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      Footer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    }),
    FormControl,
    Select,
    Spinner: () => <span>加载中</span>,
    TextInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
    useTheme: () => ({ colorMode: "day" }),
  }
})

vi.mock("../src/api/client", () => ({
  api: {
    components: vi.fn(),
    splits: vi.fn(),
    resources: vi.fn(),
    experiment: vi.fn(),
    split: vi.fn(),
    validate: vi.fn(),
    saveExperiment: vi.fn(),
    updateExperiment: vi.fn(),
  },
}))

const split = {
  id: "split-a",
  name: "Three batteries",
  version: 3,
  counts: { train: 2, val: 1 },
  execution_ready: true,
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/experiments/new", state: { splitId: "split-a" } }]}>
      <QueryClientProvider client={client}>
        <ExperimentEditorPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe("experiment editor", () => {
  beforeEach(() => {
    vi.mocked(api.components).mockRejectedValue(new Error("catalog offline"))
    vi.mocked(api.splits).mockResolvedValue({
      items: [split],
      total: 1,
      page: 1,
      page_size: 100,
    } as never)
    vi.mocked(api.resources).mockResolvedValue([])
  })

  it("starts the default train draft without waiting for the component catalog", async () => {
    renderPage()

    expect(await screen.findByDisplayValue("Three batteries 实验")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存实验" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "校验配置" })).toBeInTheDocument()
    expect(screen.getByText(/组件目录暂不可用/)).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "运行设置" })).toBeInTheDocument()
  })

  it("ignores a validation success that arrives after the config changed", async () => {
    let resolveValidation: (value: Validation) => void = () => undefined
    vi.mocked(api.validate).mockReturnValue(
      new Promise((resolve) => {
        resolveValidation = resolve
      }),
    )
    renderPage()

    await screen.findByDisplayValue("Three batteries 实验")
    fireEvent.click(screen.getByRole("button", { name: "校验配置" }))
    await waitFor(() => expect(api.validate).toHaveBeenCalled())
    fireEvent.change(screen.getByRole("spinbutton", { name: "随机种子" }), { target: { value: "43" } })
    resolveValidation({
      valid: true,
      config: {},
      split: {},
      split_text: "{}",
      split_id: "split-a",
      split_version: 3,
      receipt: {},
      execution_supported: true,
      limitations: [],
    })
    await waitFor(() => {
      expect(screen.queryByText("配置已通过校验")).not.toBeInTheDocument()
    })
    expect(screen.getByRole("button", { name: "保存实验" })).toBeDisabled()
  })
})
