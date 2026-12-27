# Default: list available commands
default:
    @just --list

# Start development server with hot reloading
dev:
    bun --hot src/entrypoints/http.ts

# Start the area map UI with hot reloading
dev-app:
    bun --hot src/entrypoints/app.ts

# Start production server
start:
    bun src/entrypoints/main.ts http

# Start the area map UI
start-app:
    bun src/entrypoints/main.ts app

# Seed fake greater-Boston areas for local development of the area map UI
seed-areas:
    bun scripts/seed-areas.ts

# Run tests
test *args:
    bun test {{args}}

# Run every test, Redis and Postgres suites included, against throwaway containers
test-integration *args:
    bun scripts/test-integration.ts {{args}}

# Play a synthetic scenario through ingestion (`just simulate list` lists them)
simulate *args:
    bun scripts/simulate.ts {{args}}

# Start the map UI on a throwaway database holding a synthetic week
demo:
    bun scripts/demo.ts

# Run tests in watch mode
test-watch:
    bun test --watch

# Type-check the project
typecheck:
    bun --bun x tsc --noEmit

# Lint TypeScript sources with oxlint
lint-ts:
    bun --bun x oxlint src/

# Lint Dockerfiles with hadolint (run as a pinned Docker container)
lint-docker:
    docker run --rm --name location-tracker-hadolint --entrypoint hadolint -v "$PWD:/workdir" -w /workdir \
        hadolint/hadolint:v2.12.0@sha256:30a8fd2e785ab6176eed53f74769e04f125afb2f74a6c52aef7d463583b6d45e \
        Dockerfile Dockerfile.dev

# Lint Markdown files with markdownlint-cli
lint-markdown:
    bun --bun x markdownlint --config .markdownlint.jsonc --ignore-path .markdownlintignore '**/*.md'

# Lint the project (TypeScript + Dockerfiles + Markdown)
lint: lint-ts lint-docker lint-markdown

# Lint and auto-fix the project
lint-fix:
    bun --bun x oxlint --fix src/
    bun --bun x markdownlint --fix --config .markdownlint.jsonc --ignore-path .markdownlintignore '**/*.md'

# Format the project
fmt:
    bun --bun x oxfmt --write src/

# Check formatting without writing
fmt-check:
    bun --bun x oxfmt --check src/

# Run Semgrep in Docker against Bun source and Dockerfiles
semgrep:
    docker run --rm \
        -v "$PWD/src:/src/src:ro" \
        -v "$PWD/Dockerfile:/src/Dockerfile:ro" \
        -v "$PWD/Dockerfile.dev:/src/Dockerfile.dev:ro" \
        -w /src \
        semgrep/semgrep:1.159.0 semgrep scan --scan-unknown-extensions --error --config auto src Dockerfile Dockerfile.dev

# Install dependencies
install:
    bun install

# Install git hooks via prek
hooks-install:
    prek install

# Build production Docker image
docker-build:
    docker build -t location-tracker .

# Build development Docker image
docker-build-dev:
    docker build -f Dockerfile.dev -t location-tracker-dev .

# Run production Docker container
docker-run: docker-build
    docker run -p 3000:3000 location-tracker

# Run development Docker container with hot reloading
docker-dev: docker-build-dev
    docker run -v ./src:/home/bun/app/src -v ./drizzle:/home/bun/app/drizzle -v ./tsconfig.json:/home/bun/app/tsconfig.json -p 3000:3000 location-tracker-dev

# Start a throwaway Redis for the geofence tests
redis-test:
    docker run -d --rm --name location-tracker-redis-test -p 6379:6379 redis:7-alpine

# Stop the throwaway Redis
redis-test-stop:
    docker stop location-tracker-redis-test

# Generate a new Drizzle migration from schema changes
db-generate:
    bun --bun x drizzle-kit generate

# Run pending database migrations
db-migrate:
    bun src/infrastructure/persistence/migrate.ts

# Open Drizzle Studio for database inspection
db-studio:
    bun --bun x drizzle-kit studio

# Start Docker Compose services
compose-up:
    # The shared monitoring network is external, so it must already exist.
    docker network inspect monitoring >/dev/null 2>&1 || docker network create monitoring
    docker compose up -d --build

# Stop Docker Compose services
compose-down:
    docker compose down

# Start dev Docker Compose services (app, Postgres, Redis, Prometheus)
up:
    docker compose -f compose.dev.yaml up -d --build

# Stop dev Docker Compose services
down:
    docker compose -f compose.dev.yaml down

# Follow Docker Compose logs
compose-logs:
    docker compose logs -f

# Send all test-data payloads to the OwnTracks endpoint
test-data url="http://localhost:3001":
    ./test-data/send-all.sh {{url}}

# Run the full CI pipeline locally (mirrors .github/workflows/ci.yml)
ci:
    bun install --frozen-lockfile
    just fmt-check
    just semgrep
    just check

# Run all checks (typecheck, lint, test)
check: typecheck lint test
