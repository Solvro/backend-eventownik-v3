# Local Setup

How to run Eventownik v3 backend and its tests on your machine.

## Prerequisites

- Node.js 22
- Docker with Compose

## 1. Install dependencies

```bash
npm ci
```

## 2. Start services

```bash
docker compose up -d
```

| Service         | Port | Purpose                                                          |
| --------------- | ---- | ---------------------------------------------------------------- |
| `postgres`      | 5432 | Dev database                                                     |
| `postgres-test` | 5433 | Test database. Tests write real rows, keep it separate from dev. |
| `redis`         | 6379 | BullMQ queues                                                    |
| `garage`        | 9000 | S3 storage (Garage, S3 API)                                      |

Garage needs a one-time setup (layout, access key, buckets). Run it once after the first start:

```bash
./garage/init.sh
```

The script is safe to run again. Do that when a new bucket is added to it (e.g. `email-attachments`).

You can start only what you need, e.g. `docker compose up -d postgres-test` if you only run tests.

## 3. Configure environment

```bash
cp .env.example .env
cp .env.test.example .env.test
```

The defaults match the compose services. `.env.test` must point at `postgres-test` (port 5433).

`TRUST_PROXY` can stay empty locally. Behind a reverse proxy or load balancer set it (a hop count like `1`, or a list of proxy IPs/CIDRs), otherwise the client IP stored as GDPR consent evidence is the proxy's address.

## 4. Prisma

```bash
npx prisma generate
```

### Dev database

```bash
npx prisma migrate dev --name <migration_name>   # create and apply a new migration
npx prisma migrate deploy                        # only apply existing migrations
npm run seed:dev                                 # seed sample data
```

Never edit a migration that was already applied. Add a new one.

### Test database

```bash
npm run migrate:test
```

This drops and recreates the test database, then applies all migrations from scratch. Run it once on first setup, and again **after switching branches, pulling, or adding a migration**. A stale test schema causes confusing failures.

## 5. Run

```bash
npm run start:dev
```

- API: `http://localhost:3000/api` (URI version `3`)
- Swagger UI: `http://localhost:3000/api/docs`

## 6. Test and check

```bash
npm test               # unit and integration tests (needs the test DB)
npm run lint
npm run typecheck
npm run format:check
```

See [integration-tests.md](integration-tests.md) for how to write integration tests.
