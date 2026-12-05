# Security operations and release gates

## Release status

Public posting is disabled by default in production. This is intentional until the deployed proxy identity, HTTPS, restricted database credentials, scans, backups and restore checks pass. Local tests cannot certify Render configuration. No hosted service has been provisioned by these changes.

The earlier GHSA-fc5q-39xc-vjpf alert for picomatch was withdrawn on 2026-11-18 because it was not a security issue. The lockfile may still contain picomatch 4.0.7; keep the npm audit in the release checks and record its current result rather than forcing a Vite downgrade or suppressing an advisory. Node, npm, Vite and pip are excluded from the final runtime image. Verify the current audit status before release.

## Dependencies and scan commands

The runtime dependency closure is pinned in `backend/requirements.txt`. Scanner tools live separately in `requirements-security.txt`; they are never copied into the runtime image. Use a clean Python environment for scans:

```sh
python -m venv .venv
# Activate .venv for your shell.
python -m pip install --upgrade pip==26.2
python -m pip install -r backend/requirements.txt -r requirements-security.txt
npm ci
npx playwright install chromium
```

Install Gitleaks, Trivy and Docker using their official instructions. From the repository root:

```sh
docker build -t unsaid:security app
python app/scripts/security_check.py --image unsaid:security
```

The command runs npm audits including build tools, pinned-runtime and installed-environment Python audits, Bandit, redacted Git-history secret scanning, working-tree secret scanning, final-image vulnerability/secret scanning and a runtime isolation probe. A missing tool, unreachable advisory database, scanner error or finding fails the command. All checks run even if an earlier check fails. `--source-only` explicitly omits container checks and is never evidence of a full release pass. Scanner logs are evidence; do not paste credentials or post contents into them.

Run application checks with `npm run check` from `app`, after installing browser binaries. Browser testing uses Playwright as a development-only dependency for actual script-execution checks; its transitive packages are Playwright and playwright-core. Bandit and pip-audit are separate development scanners. Their transitive dependencies are audited as part of the scanner environment.

## Database provisioning and migration

Never pass the Render database owner's connection string to the web service. Prepare a backup before migrating an existing database, and verify that backup in a separate database. Run migrations from a private administrative shell with these environment variables provided through protected secrets:

- `MIGRATION_DATABASE_URL`: database owner/migration connection.
- `WEB_DATABASE_PASSWORD`: new random password for `unsaid_web`.
- `MODERATOR_DATABASE_PASSWORD`: different random password for `unsaid_moderator`.

```sh
python -m backend.manage migrate
```

The web service receives only the `unsaid_web` connection as `DATABASE_URL`, plus `LIMITER_HASH_KEY`. Clear administrative variables from the web environment; do not put them in the Render web service, Docker image, frontend build, shell arguments, or Git. Rotate legacy credentials only after the replacement role is tested and a restore works. Verify that old credentials reject connections. Migration tools must preserve all preexisting post IDs, bodies and timestamps.

Compose is for a new local database. Copy `.env.example` to `.env`, generate all four independent values, then run:

```sh
docker compose up -d db
docker compose --profile operations run --rm migrate
docker compose up --build web
```

Existing Docker volumes retain their original owner/password. Do not delete the volume or assume changing `.env` changes PostgreSQL roles. Back it up and migrate with its existing owner credentials first. `docker compose down` preserves the volume; never use `down -v` on a database with posts to keep.

## Render setup

Choose `app/render.yaml` as the Blueprint path. Its root directory is `app`, Docker paths are relative to that root, auto-deploy is off, and public posting remains disabled. Provision a managed PostgreSQL database separately in the same region with a plan supporting the required backup retention. Configure restricted database network access through Render; never expose the database publicly for convenience. Do not import an owner connection with `fromDatabase` into the web service.

Set `APP_ENV=production`, `DATABASE_URL` using `unsaid_web`, and a random `LIMITER_HASH_KEY`. Migrate in the private operations environment first. The service binds Render's `PORT`; startup does not run migrations. Verify health checks, HTTP-to-HTTPS redirection and security headers:

```sh
python app/scripts/check_deployment.py https://YOUR-SERVICE.onrender.com
```

This read-only command checks HTTPS/header behavior only and always reports proxy, database isolation and restore verification separately as not verified. It never declares a release ready.

Render provisions TLS and redirects public HTTP requests at its edge. Its load balancer forwards requests to Waitress over HTTP. [Render web services documentation](https://render.com/docs/web-services#connecting-from-the-public-internet).

Flask caps request parsing at 8 KiB. The current Waitress launcher keeps its default 1 GiB body limit before handing requests to Flask. Before enabling public posting, set an 8 KiB request-body limit in Waitress (`--max-request-body-size=8192`) or at the reverse proxy. If the proxy enforces the limit, restrict direct access to Waitress. Verify oversized requests are rejected at each public ingress.

Configure `TRUSTED_PROXY_CIDRS` and `TRUSTED_PROXY_HOPS` only after verifying the actual deployment path. Do not use wildcard CIDRs or assume a fixed hop count from a blog post. From two independent clients, confirm effective client identity is distinct; prepend forged `X-Forwarded-For` values and verify they do not change the identity or reset rate limits. Test the direct origin and every alternate ingress, including a custom domain. Do not expose raw addresses in application logs while testing. If the provider cannot supply a trustworthy chain, keep posting disabled and use a verified trusted ingress. Enable `PUBLIC_POSTING_ENABLED=true` only after these checks and the release gates are recorded.

## Moderation and capacity

Use a private terminal with only `MODERATOR_DATABASE_URL` set to the moderator connection. There is no public admin HTTP endpoint.

```sh
python -m backend.manage list-posts
python -m backend.manage list-reports --limit 20
python -m backend.manage analytics
python -m backend.manage dismiss-report POST_ID REASON
python -m backend.manage delete-post POST_ID --reason 'Reason for removal' --operator 'Operator name'
python -m backend.manage security-status
python -m backend.manage prune-security
```

`analytics` reports daily page-view totals for the last 30 days using page categories only. It does not expose full URLs, search terms, or visitor-level data, and no public analytics endpoint exists.

Run the migration above before starting the new app against an existing database. Reports contain the post ID, a fixed reason, and timestamps. The queue groups repeated reports for the same post and reason without saving who reported them. Use the reason returned by `list-reports` to dismiss a report and keep the post, or use `delete-post` to remove the post and its reports.

Deletion is permanent after backups expire. Verify the post ID before running the command. Audit records contain the ID, operator, reason and time, not a copy of the deleted post. Do not put post bodies or sensitive details into reasons. Prune expired limiter records and moderation records beyond 90 days on a daily private maintenance job. At 80% capacity investigate growth; at 95% prioritize moderation or deliberate capacity changes. At the limit the application pauses posting and preserves existing posts.

## Monitoring and recovery

Configure a provider/private scheduler to collect security-status every five minutes and deliver an alert on capacity warnings, critical capacity, database failures, or at least 5% errors over 100 or more requests within five minutes. Test alert delivery by inducing a synthetic threshold in staging; merely logging a warning is not verified alert delivery. Monitor actual database disk utilization as well as application body-byte limits: indexes, logs, limiter state and provider overhead consume storage too. Keep provider access-log retention short and disclose it; application anonymity does not prevent network logs.

Schedule encrypted backups daily with at least seven days retention. Restrict backup access like live database access: backups contain public posts and retained moderation metadata. Once a month, restore into a separate restricted database, verify post count and a deterministic digest of ordered IDs/bodies/timestamps, rerun role-permission checks and record duration/result. Never restore a drill over production. A backup job without a successful restore drill is not a passed recovery gate.

## Required evidence before release

Record dates and results in the security review: automated integration/browser/concurrency/role tests; source and final-image scans; old-credential rejection; proxy spoofing checks; HTTPS; private database access; successful backup restore; and delivered alerts. Mark unavailable or failed checks as open, not passed. Repeat dependency audits weekly and on pull requests; rebuild and scan base images regularly. Preserve existing posts during migration and keep the old application stopped until rollback compatibility is established. A rollback must not restore superuser access to the web process.
