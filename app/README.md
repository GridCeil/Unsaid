# Unsaid

A responsive anonymous text feed built with React, Flask, and PostgreSQL. No accounts or public author identities. Readers can publish thoughts up to 1,000 Unicode characters, browse newest first, load earlier posts, and search the dedicated `/feed` page by keyword.

The API trims leading and trailing whitespace before validating the 1–1,000 Unicode code point limit and storing a post. Whitespace-only posts are rejected; internal spacing and line breaks are preserved. The browser counter reflects the trimmed text that will be stored.

Unsaid records daily page-view totals by page for 30 days. It stores no visitor identifiers, IP addresses, or search terms for analytics. Use the private moderator command `python -m backend.manage analytics` to view the totals; there is no public analytics endpoint.

## Run locally

Install Node.js 22+, Python 3.12+, and OpenSSL, then install dependencies from this `app` directory:

```sh
npm ci
python -m venv .venv
# Activate .venv for your shell.
python -m pip install --upgrade pip==26.2
python -m pip install -r backend/requirements.txt
npm run local
```

Open **https://localhost:5443**. HTTP requests on port 5000 redirect to HTTPS. Set `PORT` and `HTTPS_PORT` to change those ports. The launcher creates a self-signed localhost certificate in the protected per-user state directory. For clients that need to trust it, export only the public certificate from `localhost-tls.pem` using `openssl x509`. The PEM itself contains the private key.

To run Vite alongside the local launcher, set `NODE_EXTRA_CA_CERTS` to the exported public certificate before running `npm run dev`. Match the launcher's `HTTPS_PORT` if you changed it. For a separately running Flask server, set `UNSAID_DEV_API_ORIGIN` to that server’s origin.

The launcher uses protected per-user credential storage and a restricted runtime database role. It refuses unsafe credential permissions. Existing data must be backed up and migrated through the documented local migration tooling before legacy credentials are rotated. Do not delete `.runtime` or a Docker volume to repair an initialization error.

For Docker, Render provisioning, migrations, private moderation, credential rotation and security release checks, follow [Security operations](SECURITY_OPERATIONS.md). Docker startup now requires distinct owner, web and moderator passwords plus a limiter key; schema initialization is an explicit operation and no longer runs in the web process.

Social preview URLs and `/sitemap.xml` use the local HTTPS origin in local mode and Render’s service URL on Render. The `/robots.txt` file points crawlers to the sitemap. Set `UNSAID_SITE_ORIGIN` to your public HTTPS origin when deploying with a custom domain. [Render environment variables](https://render.com/docs/environment-variables).

For Render, select [`render.yaml`](render.yaml) as the Blueprint path. Set
`DATABASE_URL` to the `unsaid_web` Neon connection string and provide the
generated `LIMITER_HASH_KEY`. `OPENAI_API_KEY` is optional and stays server-side;
adding it enables the on-demand summary. Public posting remains paused until
trusted proxy settings have been verified.

## Checks

From the repository root, run:

```sh
npm run check --prefix app
```

The check builds React and starts a disposable real PostgreSQL instance on a free loopback port, then exercises Flask through its HTTP test client. It verifies persistence across application instances, the author-free response/schema, ordering and pagination, invalid content and cursors, Unicode limits, injection payloads as plain text, database outages, response security headers, and a live HTTP smoke check of the built page, JavaScript/CSS assets, health endpoint, and posting flow. The test database is deleted after shutdown. Set `PYTHON` to a Python executable if it is not discoverable. No external database service or Docker is needed for the checks.

## Privacy and deployment

Public posts contain only ID, text and timestamp. Separate short-lived keyed client hashes support abuse prevention; raw client addresses are not retained by the application. Private moderation records retain operator, reason, post ID and time for 90 days. React renders all post text as text, SQL values are parameterized, and the server validates every submission.

Posts are public and cannot currently be edited or deleted through the UI. A privacy dialog is available from the header and explains these limits. This does not provide network anonymity: hosting providers, reverse proxies, and networks may log connection information. Do not share identifying details. Before enabling public posting, complete the release gates in Security operations, including proxy verification, backups, restore drills and hosting access-log retention. Database credentials belong in deployment secrets. The included Docker setup is for local use; no hosted service has been configured.

## Dependencies

- React and React DOM provide the interactive UI; React DOM brings the scheduler runtime.
- Vite builds and serves the frontend; its build tools include Rollup and esbuild.
- Flask provides HTTP routing, JSON responses, and CLI commands; it brings Werkzeug, Jinja2, Click, Blinker, ItsDangerous, and MarkupSafe.
- Psycopg provides parameterized PostgreSQL access; its binary extra bundles the PostgreSQL client library.
- Waitress serves Flask without the development server in the container and local production mode.
- `embedded-postgres` is development-only: it brings platform PostgreSQL binaries and the Node PostgreSQL client to make isolated integration checks reproducible. It is also used by the optional local convenience server; Docker uses its own PostgreSQL service.

Versions are pinned in `backend/requirements.txt` and resolved in `package-lock.json`.
