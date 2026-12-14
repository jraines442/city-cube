# CC3 proX: migration plan

Starting point: the zero-dependency demo (`cc3-foundation`, branch `demo-v0.3`). It runs as one process on SQLite with local photo storage, and it sends notifications from inside the web process. Each step below is one branch (`step/N-name`), merged to `main` only when its acceptance checks pass.

## Step 1: PostgreSQL data layer
- Replace `node:sqlite` with the `pg` driver and a connection pool.
- Versioned migrations (for example `node-pg-migrate`). The current schema becomes migration 001.
- Config from `DATABASE_URL`.
- **Done when:** all 22 existing tests pass against PostgreSQL, run through `docker compose` for tests.

## Step 2: Photo storage in object storage
- Storage adapter with two implementations: S3-compatible (AWS S3, Azure Blob via gateway, or MinIO) and local disk for development.
- Photos are served through the API after an access check, or through short-lived signed URLs.
- **Done when:** photo tests pass for both adapters, and no photo is written to the container's disk in production mode.

## Step 3: Notification queue and worker
- Notifications are written to a `jobs` table in the same transaction as the change that triggers them.
- A separate worker process claims jobs with `SELECT … FOR UPDATE SKIP LOCKED`, sends them, and retries with backoff. Each job has an idempotency key, so a retry never sends a duplicate.
- Worker runs as its own container, with its own entry point (`node worker.js`).
- **Done when:** a killed worker's jobs are retried once, and two workers never send the same message.

## Step 4: Stateless containers
- `HOST` and `PORT` settings (listen on 0.0.0.0 in containers).
- `/healthz` (process up) and `/readyz` (database reachable).
- Graceful shutdown on SIGTERM.
- Dockerfile, plus `docker-compose.yml` with two app instances, one worker, PostgreSQL, MinIO and an nginx load balancer.
- **Done when:** stopping one app container during a test run causes no failed requests.

## Step 5: Sign-in through the city identity provider
- OIDC login (Entra ID, Okta or Keycloak). Local accounts stay available for development, behind a flag.
- Roles are mapped from identity-provider groups.
- **Done when:** a test identity provider signs a user in and the role follows the group.

## Step 6: Edge and operations
- Rate limiting at the gateway, or in Redis if it must sit inside the app.
- Structured JSON logs, OpenTelemetry traces, and Prometheus metrics.
- Backup and restore procedure for PostgreSQL and object storage, tested once.
- **Done when:** a restore from backup is verified against a copy of the test data.

## Step 7: Reporting on a read replica
- Dashboard and reporting queries run against a read replica when one is configured. They fall back to the primary otherwise.
- **Done when:** the dashboard returns the same numbers from primary and replica.

## Step 8: Air-gapped and internet-connected installs
- Runtime rule: CC3 connects only to services the city configures (database, object store, identity provider, mail relay, SMS gateway). It never fetches anything from a public site at runtime, including fonts, scripts, maps or geocoding.
- SMS sending is hard-coded to Twilio's public API. Done: `CC3_SMS_API_BASE_URL` points it at a city gateway (Twilio-compatible API), tested against a loopback gateway.
- Each release ships as an offline bundle: the app with locked production dependencies, install scripts and checksums (done: `scripts/build-bundle.sh`, verified by installing on an isolated network). Release signing is in place (`CC3_SIGNING_KEY`, `scripts/verify-bundle.sh`); still to add: container images and the Helm chart.
- Upgrades use the same bundle path in both network modes, with a pre-upgrade backup and a rollback procedure.
- Baseline (done): the full test suite passes in a network namespace that contains only loopback, with its own PostgreSQL. Result: 47 pass, 3 replica tests skipped because no replica runs in that namespace.
- **Done when:** (a) the bundle installs and passes the walkthrough on a host with no route out; (b) the isolated test run passes in CI; (c) the public pages make no external requests, checked in a browser with network blocked.

## Optional: Kubernetes
- Helm chart for the app, the worker and the ingress. Only after step 6.

## Open decisions
- Hosting: cloud or on-premises. This decides between managed services and self-hosted MinIO and PostgreSQL.
- Identity provider: which one the city uses.
- Compliance: whether the data must stay in a specific region or meet FedRAMP or StateRAMP requirements.
