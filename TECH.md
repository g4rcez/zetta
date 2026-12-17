# Development

How to work on Zetta's code. To run Zetta, see [Install](README.md#install) and [Infrastructure](README.md#infrastructure) in the README.

The workspace started from [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack): React, TanStack Router, Elysia and more, in TypeScript.

## Stack

- **TypeScript** - For type safety and improved developer experience
- **TanStack Router** - File-based routing with full type safety
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **Elysia** - Type-safe, high-performance framework
- **Bun** - Runtime environment
- **Drizzle** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Electrobun** - Lightweight desktop shell for web frontends
- **Oxlint** - Oxlint + Oxfmt (linting &amp; formatting)
- **Vite+** - Unified Vite toolchain, workspace task runner, linting, and formatting

## Getting Started

First, install the dependencies:

```bash
bun install
```

## Database Setup

This project uses PostgreSQL with Drizzle ORM. You do not need to install it.

- **Embedded (default).** Leave `DATABASE_URL` empty in `apps/server/.env`. Build the Postgres runtime once with `bun run db:runtime` (macOS and Linux; needs a C compiler, make, perl, bison and flex). The server then starts its own Postgres in `~/.zetta/postgres` (`ZETTA_HOME` changes the folder) and applies pending migrations at boot. `bun run db:embedded start|stop|status|url` controls it without the server, for `bun run db:studio`.
- **Your own Postgres.** Set `DATABASE_URL` to a Postgres 18 with the `vector` and `unaccent` extensions (`bun run db:start` runs one in Docker or Podman) and apply the migrations with `bun run db:migrate`. The Docker install does this for you: a one-shot `migrate` service applies them before the server starts.

See [docs/decisions/embedded-postgres.md](docs/decisions/embedded-postgres.md). `ZETTA_TEST_DB=embedded bun test` in `apps/server` runs the database-backed tests on a throwaway embedded Postgres.

Then, run the development server:

```bash
bun run zetta
```

`bun run zetta` starts the API and the web app together (it also prepares Postgres and a local certificate). `bun run dev` starts only the web dev server, the landing site and the infra `alchemy dev` task, not the API; the API alone is `cd apps/server && bun run dev:server`.

Open [https://localhost:3000](https://localhost:3000) in your browser to see the web application (accept the self-signed certificate once).  
The API runs at `http://127.0.0.1:6000`. The web dev server forwards `/api` to it, so use the web address only.

### Ports: development versus installed

`bun run zetta` and an installed Zetta (the Docker layout in the [README](README.md#install)) use different ports. Pages that name a port say which layout they mean.

| Layout                              | Web app                                        | API                                            | Postgres                                                              |
| ----------------------------------- | ---------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------- |
| Development (`bun run zetta`)       | 3000, HTTPS (`apps/web/vite.config.ts`)        | 6000 (`PORT=6000`), plain HTTP                 | The embedded Postgres the server starts, or the one in `DATABASE_URL` |
| Installed or Docker (`zetta start`) | 3001 (`--port` or `ZETTA_WEB_PORT` changes it) | 3000, on this computer only (`ZETTA_API_PORT`) | 5432, on this computer only                                           |

The server listens on `PORT` and falls back to 3000 when it is not set. The web dev server forwards `/api` to `http://127.0.0.1:6000`, so in development the API needs `PORT=6000` (`bun run dev:portless` and `scripts/zetta.sh` export it).

### HTTPS on `zetta.local` with portless

`bun run dev:portless` runs the API and the web app behind [portless](https://portless.sh) (`npm install -g portless`, Node.js 24+). portless terminates HTTPS with a locally trusted certificate, so the app is at [https://zetta.local](https://zetta.local) without a port or a browser warning. The first run asks for `sudo` once (port 443, the `zetta.local` line in `/etc/hosts`, trusting the portless CA). `ZETTA_SERVER_URL` (the one public address, `https://zetta.local` by default; set it to use another host) is exported by the script, so `.env` does not change. Google refuses `.local` and LAN-IP redirect URIs for a "Web application" client, so create the Google OAuth client as **Desktop app** and set the plugin's Client type to Desktop app: when the browser runs on the same computer as the server, Zetta catches Google's redirect itself; on any other device the page ends on `127.0.0.1` and does not load, so you copy its address back into the box Zetta shows (it stays there across reloads).

portless keeps the proxy's settings between runs. If it already runs with another TLD, stop it first (`portless proxy stop`); the script then starts it with `.local`. portless recommends `.test` because `.local` can clash with mDNS/Bonjour on some networks.

## Testing

- `bun run verify` runs the linter, the typecheck of every package that can be checked without extra tooling (all but `apps/desktop` and `apps/landing`) and the unit suites of `apps/web`, `apps/cli`, `apps/landing`, `apps/server`, `apps/desktop`, `packages/*`, `tools` and `scripts`. The server run takes about 80 seconds and prints how many tests it skipped (about 2,650 at the time of writing): the database, Docker and VM suites skip without a database. CI's `test` job runs them; `ZETTA_TEST_DB=embedded bun test` in `apps/server` runs the database ones locally, and `bun run test:full` runs every one of them (see below). `scripts/verify-coverage.test.ts` fails when a workspace package is left out of the typecheck or test list. The run also fails on unformatted files (`oxfmt --list-different`) and ends with a `FLAKY` list when a web test file passed only on retry.
- Web tests must run from `apps/web` (`cd apps/web && bun test`): its `bunfig.toml` preloads the test environment.
- Server tests run from `apps/server` (`bun test`). Suites that need a database skip unless their variable points at a migrated scratch database (never a database you keep data in):
  - `ZETTA_CHAT_TEST_DATABASE_URL`: most `*.integration.test.ts` suites (chat, memory, tasks, settings, preferences and more).
  - `ZETTA_TEST_DATABASE_URL`: the identity suites (`modules/identity`, `modules/runtime/runs-restart.integration.ts`, CI runs each proof in the `identity-proofs` job; locally run `bash scripts/verify-identity-auth.sh <target>`, which needs Docker and the `pgvector/pgvector:pg18-trixie` image); they also need `ZETTA_TEST_DATABASE_ALLOW_MUTATION=identity-tests`.
  - `ZETTA_INSTANCE_TEST_DATABASE_URL`: the instance table suite (`modules/runtime/instance.integration.test.ts`).
  - `ZETTA_SIGNALS_TEST_URL`: the Postgres signals suite (`modules/events/pg-signals.integration.test.ts`).
  - `ZETTA_TEST_DB=embedded`: starts a throwaway embedded Postgres and fills the chat, instance and signals variables for you (not `ZETTA_TEST_DATABASE_URL`); it needs `bun run db:runtime` once. CI sets this on macOS and the four URLs on Ubuntu.
  - `ZETTA_TEST_DB=containers`: starts a throwaway Postgres in a container with Testcontainers (`apps/server/src/test-support/containers.preload.ts`): the CI image (`pgvector/pgvector:pg18-trixie`), a database called `zetta_test`, the repository's migrations, removed when the run ends. It fills the same three variables as `embedded`. Because the database is called `zetta_test`, the suites that insist on a dedicated test database (connections, machines, chat credentials and machine) run too; they skip on `embedded`. Needs Docker or Podman.
- Suites that need Docker or a VM skip unless `ZETTA_DOCKER_TEST=1` or `ZETTA_VM_TEST=1` is set.
- Four variables open the real-container and real-browser suites, and nothing in `verify` or the `ci.yml` jobs sets them: `ZETTA_DOCKER_TEST=1` (bot container isolation in `chat/harness-docker.test.ts`, needs the `zetta-harness` image from `docker/harness`; the playground container runner in `playground/runner-container.test.ts`), `ZETTA_VM_TEST=1` (desktop containers in `computer/vm-docker.test.ts`, needs the `zetta-desktop` image from `docker/desktop`), `ZETTA_VAULT_TEST=1` (the OpenBao and Vaultwarden plugins in `integrations/plugins/vault/vault-real.test.ts`, needs the `bw` CLI) and `ZETTA_COMPUTER_TEST=1` (real Chromium through agent-browser in `computer/*.test.ts`; the profile suite also needs `ZETTA_CHAT_TEST_DATABASE_URL`). `.github/workflows/container-suites.yml` runs the first three weekly and on demand (Actions, "Run workflow") on a Linux runner with Docker; the `ZETTA_COMPUTER_TEST` suites still run only by hand.
- `bun run test:full` (`scripts/test-full.sh`) runs the whole server suite with every opt-in suite on: `ZETTA_TEST_DB=containers`, the GreenMail mail suites (`ZETTA_TEST_GREENMAIL=1`, a GreenMail container per suite, also started with Testcontainers), `ZETTA_DOCKER_TEST`, `ZETTA_VM_TEST`, `ZETTA_VAULT_TEST` and `ZETTA_COMPUTER_TEST`. It finds the engine (Docker, or Podman with a `docker` link on `PATH`, `DOCKER_HOST` set to Podman's socket and `TMPDIR` under `/private/tmp` on a Mac), checks that the `zetta-harness`, `zetta-browser` and `zetta-desktop` images exist and prints the build command for a missing one, and runs `bun test` under `timeout`. Arguments go to `bun test` (`bun run test:full src/modules/mail`). `ZETTA_FULL_SKIP_CHROME=1` leaves out the real-Chrome suites, which open Chrome windows on the computer. It takes about ten minutes. Two tests always skip on a Mac: the workspaces case in `terminal.integration.test.ts` (it runs in its own mode only) and `computer-docker.test.ts` "reaches the site only by that route" (its egress is a unix socket in a shared folder, which does not connect across the engine's VM; it runs on Linux).

## List endpoints

Every `GET` that returns a list answers `{ items, nextCursor }` (`@zetta/core/page`). `?cursor=` is the opaque `nextCursor` of the page before, `?limit=` is 1 to 100 (default 50), and `nextCursor` is `null` on the last page. A bad cursor or limit is a 400. Mail conversations are the exception on size and cursor: the mail provider sets both (30 a page).

- Server: `apps/server/src/modules/pagination.ts`. `pageQuery` parses the query. `keyset()` pages database rows: the last key is unique, all keys sort one way, none is ever null. `pageArray()` pages a list built in memory.
- A store keeps its `list()` for the tools that call it (MCP, chief) and adds a paged method beside it.
- Web: `apps/web/src/lib/page.ts` and `components/load-more.tsx`. A screen never assumes it holds a whole list: load more, search on the server, read one record by id, and take counts from a summary route. `fetchAllPages` is only for a set that is saved or drawn as a whole.
- `apps/server/src/modules/list-contract.test.ts` fails for a `GET` that is not listed in `list-contract-routes.ts`, as a list or as exempt with a reason. A list route's integration test calls `expectPage` (`src/test-support/expect-page.ts`).

## UI Customization

React web apps in this stack use the [https://github.com/g4rcez/components](https://github.com/g4rcez/components) and shadcn/ui primitives through `packages/ui`.

- Avoid to write CSS, prefer the tailwindcss styles
- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@zetta/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation; run `bun run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`; the framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

### Alchemy

- Target: Axiom observability
- Configure provider accounts: `cd packages/infra && bunx alchemy profile edit`
- Dev: bun run dev
- Deploy: bun run deploy:infra
- Destroy: bun run destroy

`alchemy profile edit` stores the selected Axiom, Cloudflare, Neon, PlanetScale, and/or Prisma provider profiles under `~/.alchemy`; no provider-specific setup command is required.

Deploys are staged and default to a personal `dev_<username>` stage. For production, run the deploy with an explicit stage from `packages/infra`:

```bash
cd packages/infra && bunx alchemy deploy --stage production
```

Alchemy creates a stage-specific Axiom dataset and a least-privilege ingest token. `dev` injects the credentials into the observed apps without writing the token to an env file.  
For a deployed Docker image, pass `AXIOM_API_KEY`, `AXIOM_DATASET`, and `AXIOM_EDGE_URL` through the target platform's secret manager. Local observed development runs through Alchemy with the credentials injected in memory.

### A server of your own

`bun run infra <command>` installs Zetta on one Arch Linux server over SSH and keeps it updated; the guide is [docs/operations/vps.md](docs/operations/vps.md). The code is in `packages/infra/src`, one folder per kind of infra (`vps`) beside a shared `core`. `bun run compile:cli` builds the `zetta` program (`apps/cli/dist`), which runs the same commands as `zetta infra <command>` with no clone of the repository. `zetta audit verify <file>` checks an exported activity pack offline ([docs/operations/governance.md](docs/operations/governance.md)).

Reviews of videos and pictures, client portals (a link with no account) and Android phones as computers are described in [docs/operations/reviews.md](docs/operations/reviews.md), [docs/operations/portal.md](docs/operations/portal.md) and the "Android phones" section of [docs/operations/runtime-modes.md](docs/operations/runtime-modes.md). Monthly bot budgets are in [docs/operations/budgets.md](docs/operations/budgets.md). The connected apps catalog and how bots run an app's tools are in [docs/operations/composio.md](docs/operations/composio.md). The workspace drive is in [docs/operations/drive.md](docs/operations/drive.md).

### Docker Compose

These commands are for developing Zetta. A server that people use is installed and run with the `zetta` program (`curl -fsSL https://zettabot.app/install | bash`, then `zetta start | stop | status | update`), which registers the updater the app's **Update** page needs; a stack started with `docker compose` by hand has no updater and no version stamp.

- Target: web + server + Postgres
- Config: `docker-compose.yml` (app Dockerfiles live in `apps/*/Dockerfile`)
- Build images: bun run docker:build
- Start: bun run docker:up
- Logs: bun run docker:logs
- Stop: bun run docker:down

Environment variables are read from each app's `.env` file (baked into web builds for public variables) and overridden in `docker-compose.yml` for container networking.

For more details, see the guide on [Deploying with Docker Compose](https://www.better-t-stack.dev/docs/guides/docker).

## Git Hooks and Formatting

`lefthook.yml` runs these hooks. Before each commit, on the staged files: `oxlint --fix` (JavaScript and TypeScript), `oxfmt --write` (every format it supports, except `packages/db/*-test-migrations/**`) and `scripts/check-public-hygiene.sh staged`. Before each push: the same hygiene check on all tracked files.

`bun run check` is the whole-repository version (`oxlint && oxfmt --write`). It rewrites files, so to format only your own changes run `bunx oxfmt --write <files>`.

## Project Structure

```
zetta/
├── apps/
│   ├── web/         # Web app (React + TanStack Router)
│   ├── server/      # API and everything that runs (Elysia)
│   ├── desktop/     # Desktop app (Electrobun)
│   ├── cli/         # The `zetta` command line
│   ├── mobile/      # Phone app: a Capacitor shell around the web app, with Android and iOS projects
│   └── landing/     # Public site (Astro)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── auth/        # Authentication configuration & logic
│   ├── db/          # Database schema, migrations and the embedded Postgres
│   ├── core/        # Types and rules shared by the web app and the server
│   ├── mobile-shell/ # Native iOS and Android side of the phone app, as a Capacitor plugin
│   ├── harness/     # The agents a bot can run on, and their models
│   ├── laya/        # The built-in decision model
│   ├── render/      # Rendering of bot-made interface blocks
│   ├── config/      # Shared TypeScript configuration
│   └── infra/       # Server install, one folder per kind of infra; Alchemy (observability)
├── docker/          # Images for bot runs, browsers, desktops and the scale example
├── docs/            # Wiki, operations and decisions
└── scripts/         # Installer helpers, end-to-end checks and fixtures
```

## Available Scripts

- `bun run zetta`: Start the API and the web app for development (also prepares Postgres and a local certificate)
- `bun run dev`: Start the web app, the landing site and the infra dev task (not the API: use `bun run zetta`)
- `bun run build`: Build all applications
- `bun run dev:web`: Start only the web application
- `bun run check-types`: Check TypeScript types across all apps
- `bun run db:push`: Push schema changes to database
- `bun run db:generate`: Generate database client/types
- `bun run db:migrate`: Run database migrations
- `bun run db:studio`: Open database studio UI
- `bun run db:runtime`: Build the embedded Postgres runtime for this computer
- `bun run db:embedded start|stop|status|url`: Control the embedded Postgres without the server
- `bun run check`: Lint, then rewrite formatting in place (`oxlint && oxfmt --write`). It changes files and does not typecheck.
- `bun run verify`: Lint, typecheck every package that can be checked without extra tooling, and run the unit suites of every app and package, including the server (about 80 seconds there; database, Docker and VM suites skip and the skipped count is printed). The same steps as the `checks` job in CI
- `bun run lint`: Run Vite+ lint checks
- `bun run format`: Run Vite+ formatting
- `bun run staged`: Run Vite+ checks against staged files
- `bun run dev:desktop`: Start the Electrobun desktop app with HMR
- `bun run build:desktop`: Build the stable Electrobun desktop app
- `bun run build:desktop:canary`: Build the canary Electrobun desktop app
- `bun run infra <command>`: Install Zetta on a server of your own and keep it updated (docs/operations/vps.md)
- `bun run compile:cli`: Build the `zetta` program as one file
- `bun run docker:build`: Build the Docker Compose images
- `bun run docker:up`: Build and start the Docker Compose stack
- `bun run docker:logs`: Tail logs from the Docker Compose stack
- `bun run docker:down`: Stop the Docker Compose stack

## Better Auth Schema Generation

After changing auth plugins or schema options, run `bun run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.
