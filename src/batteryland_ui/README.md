# BatteryLand UI

React application for the BatteryLand FastAPI service. All pages use Tailwind CSS v4, shadcn/ui, and lucide icons. React Router handles navigation, TanStack Query handles API state, and ECharts renders charts. The UI contract is in `../../docs/architecture/ui-design-system.md`.

```sh
bun install --frozen-lockfile
bun run dev
```

Vite proxies `/api` to `http://127.0.0.1:8000`. Set `VITE_PROXY_TARGET` to change the backend address. Regenerate API types after changing the OpenAPI contract with `bun run generate:api`.

Run `bun run verify` for type checks, formatting, unit tests, and a production build. Run `bun run test:e2e:workbench` for the browser workflow against the versioned API contract fixtures.
