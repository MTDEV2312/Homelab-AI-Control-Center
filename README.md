# Homelab AI Control Center

Unified web control center and AI-ready operations layer for homelab administrators. It monitors Docker containers, Uptime Kuma monitors, and n8n workflows, streams live redacted logs, assists diagnostics with structured evidence, and executes audited recovery actions without replacing underlying homelab tools.

## Key Capabilities

| Area | What it provides |
| --- | --- |
| **Docker Engine Monitoring & Logs** | Container status, CPU/memory/uptime metrics, on-demand health checks, `start`/`stop`/`restart` actions, and live SSE log streaming with automatic secret redaction. Supports Unix sockets, Windows named pipes (`npipe`), and HTTP/TCP socket proxies. |
| **Controlled Operations & Audit** | Risk-tiered operations (`L2` start/restart, `L3` stop) requiring explicit human confirmation tokens before execution, recorded in a deduplicated and paginated audit trail. |
| **Incident Management** | Lifecycle tracking (`open` → `investigating` → `mitigated` → `resolved`) separating unconfirmed hypotheses from evidence, executed actions, and confirmed root causes. |
| **Read-Only Integrations (L0)** | Uptime Kuma status-page monitor sync with service linking, plus active n8n workflow tracking and failed execution visibility (archived workflows excluded). |
| **AI Diagnostics & MCP** | OpenAI-compatible `/v1/chat/completions` adapter (Ollama, LM Studio, vLLM, or cloud providers), browser-native WebMCP tool registration, and a JSON-RPC 2.0 MCP endpoint (`POST /api/mcp`). |
| **Storage & Live Events** | Native Node.js `node:sqlite` persistence (WAL mode, `PRAGMA user_version` migrations) with automatic in-memory fallback, plus an SSE event bus (`GET /api/events`). |

## Quick Start

### Prerequisites

- **Docker Engine** with Docker Compose (recommended for deployment), **or**
- **Node.js 24+** and **pnpm 12.x** for local development.

### Option A — Docker Compose (Recommended)

1. Copy `.env.example` to `.env` and set any optional integrations you want to enable.
2. Build and start the stack (`docker-proxy`, `api`, and `web`):

   ```sh
   docker compose up --build -d
   ```

3. Open the web UI on port `3000` (configurable via `WEB_PORT`). Nginx serves the built Vue app and proxies `/api/*` and SSE streams to the Fastify API container, while `tecnativa/docker-socket-proxy` mediates Docker Engine access.

### Option B — Local Development

1. Install dependencies:

   ```sh
   pnpm install
   ```

2. Copy `.env.example` to `.env` (or leave unset to run in zero-config in-memory mode):

   ```sh
   cp .env.example .env
   ```

3. Start the API server (listens on port `3001`):

   ```sh
   pnpm dev:api
   ```

   To load environment variables from `.env` directly with Node.js:

   ```sh
   node --env-file=.env --experimental-strip-types src/server.ts
   ```

4. Start the frontend dev server in another terminal (Vite on port `3000`, proxies `/api` to the API):

   ```sh
   pnpm dev:web
   ```

## Configuration (`.env`)

All `your_*_here` placeholder values are ignored automatically, and unconfigured or unreachable integrations degrade cleanly to `unconfigured` or `unavailable` without blocking startup.

| Variable | Description | Example / Default |
| --- | --- | --- |
| `PORT` | Fastify API listening port | `3001` |
| `SQLITE_DB_PATH` | Path to SQLite database file; leave unset for in-memory mode | `your_sqlite_database_file_path_here` |
| `DOCKER_HOST` | Docker Engine proxy URL, TCP host, Unix socket, or Windows named pipe (`npipe`) | `your_docker_proxy_url_here` |
| `DOCKER_SOCKET_PATH` | Local Docker socket path when connecting without `DOCKER_HOST` | `your_docker_socket_path_here` |
| `DOCKER_TIMEOUT_MS` | Docker Engine HTTP/IPC request timeout in milliseconds | `5000` |
| `UPTIME_KUMA_URL` | Uptime Kuma base URL (read-only L0) | `your_uptime_kuma_url_here` |
| `UPTIME_KUMA_SLUG` | Public status page slug queried from Uptime Kuma | `your_uptime_kuma_status_page_slug_here` |
| `UPTIME_KUMA_TIMEOUT_MS` | Uptime Kuma request timeout in milliseconds | `5000` |
| `N8N_URL` | n8n instance base URL (read-only L0) | `your_n8n_url_here` |
| `N8N_API_KEY` | n8n REST API key (`X-N8N-API-KEY`) | `your_n8n_api_key_here` |
| `N8N_TIMEOUT_MS` | n8n API request timeout in milliseconds | `5000` |
| `LLM_BASE_URL` | OpenAI-compatible base URL (Ollama, LM Studio, vLLM, or cloud) | `your_llm_base_url_here` |
| `LLM_MODEL` | Model name used by the diagnostic assistant | `your_llm_model_here` |
| `LLM_API_KEY` | Optional Bearer token for the LLM provider | `your_llm_api_key_here` |
| `LLM_TIMEOUT_MS` | LLM request timeout in milliseconds | `30000` |

### Docker Compose Overrides

| Variable | Description | Default |
| --- | --- | --- |
| `WEB_PORT` | Host port mapped to the Nginx web container | `3000` |
| `DOCKER_SQLITE_DB_PATH` | Container SQLite file path inside the `/data` volume | `/data/control-center.db` |
| `DOCKER_COMPOSE_DOCKER_HOST` | Docker Engine endpoint used by the `api` container | Internal `docker-proxy` service on port `2375` |
| `DOCKER_COMPOSE_DOCKER_SOCKET_PATH` | Optional socket path override inside the `api` container | Empty |

## Architecture & Tech Stack

- **Frontend**: Vue 3 + Vite 8 + TypeScript, `EventSource` SSE streams, WebMCP (`navigator.modelContext` / `document.modelContext`).
- **Backend**: Fastify 5 + Node.js 24 (`--experimental-strip-types`), zero-extra-dependency HTTP/`fetch` adapters, native `node:sqlite`.
- **Testing**: Vitest + Happy DOM + Vue Test Utils + Docker E2E runner.

```text
src/
├── adapters/      # Docker Engine, SQLite, Uptime Kuma, n8n, OpenAI-compatible LLM
├── components/    # Dashboard, ServiceLogs, ServiceHealth, ServiceOperations, ServiceIncidents, ListPagination, etc.
├── config/        # Environment parsing and adapter wiring (env.ts)
├── interfaces/    # Domain contracts and TypeScript interfaces
├── routes/        # Fastify REST, SSE, and MCP route handlers
├── services/      # Business logic, EventBus, MCP server, WebMCP registration
├── App.vue        # Root dashboard state and SSE stream coordination
└── server.ts      # API entrypoint
deploy/            # Nginx reverse proxy & SSE configuration
scripts/           # Docker Compose end-to-end verification script
tests/             # Unit, component, integration, and E2E test suites
```

## API & MCP Reference

### REST & SSE Endpoints

| Group | Endpoints |
| --- | --- |
| **Health & Live Events** | `GET /api/health`, `GET /api/events` |
| **Services, Logs & Checks** | `GET /api/services`, `POST /api/services`, `GET /api/services/:id`, `GET /api/services/:id/logs`, `GET /api/services/:id/logs/stream`, `POST /api/services/:id/health-check`, `GET /api/services/:id/health-checks` |
| **Operations & Audit** | `POST /api/operations/request`, `POST /api/operations/:id/confirm`, `GET /api/operations/pending`, `GET /api/audit` |
| **Incidents** | `GET /api/incidents`, `POST /api/incidents`, `PATCH /api/incidents/:id` |
| **Uptime Kuma (L0)** | `GET /api/uptime-kuma/monitors`, `POST /api/uptime-kuma/monitors/:monitorId/link` |
| **n8n (L0)** | `GET /api/n8n/workflows`, `GET /api/n8n/executions/failed` |
| **AI Assistant & Tools** | `POST /api/assistant/diagnose`, `GET /api/tools`, `POST /api/tools/execute` |
| **MCP Server** | `GET /api/mcp/status`, `POST /api/mcp` |

### MCP Tools

| Tool | Risk Level | Description |
| --- | --- | --- |
| `list_services` | L0 (Read) | List registered services with optional status and limit filters |
| `get_service_status` | L0 (Read) | Inspect live container status and CPU/memory/uptime metrics |
| `search_logs` | L0 (Read) | Filter service logs by query text, severity level, and time window |
| `list_incidents` | L0 (Read) | List recorded incidents filtered by `service_id` and `status` |
| `request_service_operation` | L2 / L3 (Controlled Write) | Queue a pending `start`, `stop`, or `restart` operation requiring human confirmation |

## Scripts & Verification

| Command | Purpose |
| --- | --- |
| `pnpm dev:api` | Start Fastify API using Node.js native TypeScript stripping |
| `pnpm dev:web` | Start Vite frontend dev server on port `3000` |
| `pnpm build` | Build production frontend assets into `dist/` |
| `pnpm start:api` | Start API server directly in production mode |
| `pnpm test` | Run the full Vitest unit, component, integration, and E2E suite |
| `pnpm test:e2e` | Run the integrated control center E2E suite (`tests/e2e`) |
| `pnpm test:docker-e2e` | Run `scripts/e2e-docker.mjs` against the containerized stack |

### Verification Checklist

- [ ] `pnpm test` passes with zero failures.
- [ ] `pnpm build` produces `dist/` cleanly.
- [ ] `GET /api/health` returns `status: "ok"` and reports integration readiness.
- [ ] Registering a Docker service displays live status, metrics, health checks, and streaming logs.

## Security & Risk Model

- **Risk Tiers**: Read operations stay `L0`; container `start`/`restart` (`L2`) and `stop` (`L3`) always create a pending operation with an expiring confirmation token before execution.
- **Secret Redaction**: Log snapshots, SSE log streams, and AI diagnostic inputs redact tokens, Bearer credentials, and secrets before leaving the backend.
- **Least-Privilege Integrations**: Uptime Kuma and n8n adapters are strictly read-only (`L0`). Containerized deployments isolate Docker socket access behind `tecnativa/docker-socket-proxy` with explicit capability flags.
