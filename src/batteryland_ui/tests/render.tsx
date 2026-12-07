import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { type RenderOptions, type RenderResult, render } from "@testing-library/react"
import type { ReactElement, ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"

export function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

type ProviderOptions = RenderOptions & {
  client?: QueryClient
  entry?: string
  router?: boolean
}

/** Render inside a fresh QueryClient and, by default, a memory router. */
export function renderWithProviders(
  ui: ReactElement,
  { client = createQueryClient(), entry = "/", router = true, ...options }: ProviderOptions = {},
): RenderResult & { client: QueryClient } {
  const tree = router ? <MemoryRouter initialEntries={[entry]}>{ui}</MemoryRouter> : ui
  return {
    client,
    ...render(<QueryClientProvider client={client}>{tree}</QueryClientProvider>, options),
  }
}

/** A wrapper for renderHook callers that need the same query defaults. */
export function queryClientWrapper(client: QueryClient = createQueryClient()) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}
