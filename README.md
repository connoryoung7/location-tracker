# location-tracker

## Setup

### Prerequisites

- [Bun](https://bun.sh)
- [prek](https://prek.j178.dev) (`brew install prek`)
- [Docker](https://www.docker.com) — required by `just lint` / `just check`
  (used to run hadolint in a pinned container)

### Install

```sh
bun install
prek install   # or: just hooks-install
```

### Git hooks

[prek](https://prek.j178.dev) manages the pre-commit hooks defined in `prek.toml`:

- **oxfmt** — formats staged TypeScript files
- **oxlint** — lints staged TypeScript files
- **conventional-commit** — enforces [Conventional Commits](https://www.conventionalcommits.org) on commit messages

Commit messages must follow the format:

```text
<type>[optional scope][optional !]: <description>
```

Valid types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `revert`

Examples:

```text
feat(auth): add API key rotation
fix: handle null location payload
chore!: drop support for MQTT v3
```

## Commands

`just` lists every recipe. The ones for day-to-day work:

| Command                          | What it does                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `just install`                   | Install dependencies                                                                                                                         |
| `just db-migrate`                | Apply SQLite migrations to `DB_PATH`. The servers also migrate on startup; Postgres has no migration files and creates its tables on startup |
| `just dev` / `just dev-app`      | The ingestion API (`POST /pub`) / the map UI, with hot reload                                                                                |
| `just demo`                      | The map UI on a throwaway database holding a synthetic week. Needs no phone, `.env` or real data                                             |
| `just simulate list`             | List the synthetic scenarios                                                                                                                 |
| `just simulate <scenario>`       | Play a scenario through ingestion in-process and diff the outcome against what it expects; `all` runs every one                              |
| `just simulate <scenario> <url>` | Send a scenario to a running ingestion server instead, as `sim-` users                                                                       |
| `just test`                      | All tests. Suites that need Redis or Postgres skip, with a notice, when those aren't running                                                 |
| `just test-integration`          | All tests, Redis and Postgres suites included, against throwaway containers (needs Docker)                                                   |
| `just typecheck` / `just lint`   | `tsc`, then oxlint, hadolint and markdownlint                                                                                                |
| `just check`                     | Typecheck, lint and test, as CI does                                                                                                         |

### Tests

`just test` passes on a clean checkout with nothing running. The Redis and Postgres suites run when
`TEST_REDIS_URL` / `TEST_POSTGRES_URL` are set (a Redis on `redis://localhost:6379/1` is picked up without one);
`REQUIRE_TEST_SERVICES=1`, set in CI and by `just test-integration`, turns a skip into a failure. These are separate
from `REDIS_URL` and the `POSTGRES_*` settings on purpose: the suites flush what they connect to.

Each repository port has one contract suite (`src/repository/*/*-repository.contract.ts`) that the SQLite and
Postgres backends both run.

### Scenarios

`src/test/scenarios/catalog/` holds synthetic days: places, devices, what they observe and how their fixes reach the
server (delayed, repeated, dropped), and what the server should make of it. The same seed always gives the same
payloads. Each run is checked against the area events, moves, stored fixes, visits and time-at-place totals the
scenario expects. A scenario today's code gets wrong carries a `knownIssue` and runs as `test.failing` until it is
fixed. See `src/test/scenarios/scenario.ts` for the format; the reference day is `reference-day.ts`.

## Data model

[`docs/data-model.md`](docs/data-model.md) lists what is stored where, which records are authoritative, and the rules
later work relies on: `tid` as the person, the fix fingerprint, retention.

## SQLite Studio

`just db-studio` starts Drizzle Studio at <https://local.drizzle.studio> using the
SQLite file at `DB_PATH` (default: `location-tracker.db`). Bun loads `DB_PATH` from
`.env`; a value passed in the shell takes precedence. Studio does not require
`ENCRYPTION_KEY` or Redis. Initialize the database with `just db-migrate` before
inspecting application tables.

Studio uses the development-only `@libsql/client` driver; the application continues
to use `bun:sqlite`. This command inspects SQLite even when the application is
configured to use Postgres.
