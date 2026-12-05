# Unsaid

Anonymous, account-free space to post, search, and report public thoughts, built
with **React**, **Flask**, and **PostgreSQL**.

**Live demo:** https://unsaid-ktiq.onrender.com (read-only; posting is disabled)

> Hosted on Render's free tier with Neon PostgreSQL. The first load after
> idle time can take up to a minute while the services wake up.

![Unsaid feed](docs/screenshot.png)
![Unsaid feed on mobile](docs/screenshot-mobile.png)

## Features

- Publish text posts of up to 1,000 Unicode characters.
- Browse newest posts first and load older posts.
- No accounts, profiles, or public author identities.
- On-demand AI summary of up to ten recent posts (when an API key is configured).
- Private post reports, shared rate limits, and moderator-only removal tools.
- Input validation, loading indicators, and recoverable error states.
- Responsive layout and an accessible privacy dialog.

## How I built this

- **Tools:** Codex for coding and review; React and Vite for the interface; Flask
  and Psycopg for the API; PostgreSQL for posts and private safety data; Docker
  Compose for local setup; Neon for the hosted database; Playwright and GitHub
  Actions for browser checks and continuous integration.
- **Spec:** I kept the scope in [`PROJECT_PLAN.md`](PROJECT_PLAN.md) as shipped,
  next, and later work. The key constraints were anonymous public posts, private
  reports, bounded abuse controls, and no visitor identifiers in product analytics.
- **Output checks:** `npm run check --prefix app` builds the interface, runs the
  API/security checks against disposable PostgreSQL, and exercises the site in
  Chromium. GitHub Actions runs that command for pushes and pull requests.
- **AI mistake caught:** The first database migration tried to harden newly
  created roles with `ALTER ROLE`. Neon allowed creating restricted child roles
  but rejected altering their attributes. I reproduced the failure with a
  rollback-only database probe, moved the restrictions into `CREATE ROLE`, and
  reran the migration check successfully.

## Quick start with Docker

Install Docker with Compose, then run from the repository root:

```sh
cd app
cp .env.example .env
```

Set `POSTGRES_PASSWORD` in `.env` to a fresh alphanumeric password, then run:

```sh
docker compose up --build
```

Open **http://localhost:5000**. On PowerShell, use
`Copy-Item .env.example .env` instead of `cp`.

Posts persist in a Docker volume. Stop the app with `docker compose down`.

## Run without Docker

Requires Node.js 22+ and Python 3.12+. From the repository root:

```sh
cd app
npm ci
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
npm run local
```

On Windows PowerShell, create the environment with `python -m venv .venv`
and activate it with `.venv\Scripts\Activate.ps1`.

Open **http://localhost:5000**. This mode starts a bundled PostgreSQL server
and saves posts in `app/.runtime/local-postgres`. Stop it with Ctrl+C.

For separate React/Flask development servers or an existing PostgreSQL
database, see the [application setup guide](app/README.md#local-development).

## Tests

After installing the Node and Python dependencies, run from the repository
root:

```sh
npm run check --prefix app
```

This builds React and runs the backend and browser checks against disposable
test data. No external database service is needed.

## Project plan

See [PROJECT_PLAN.md](PROJECT_PLAN.md) for the roadmap and GitHub Actions
workflow for automatic checks on pushes and pull requests.

## Project structure

```text
app/
  backend/       Flask JSON API and PostgreSQL schema
  frontend/      React UI and styles
  scripts/       Local server and verification commands
  tests/         API integration and live HTTP checks
  compose.yaml   Local Docker services
```

## Privacy and current limits

Posts are public and cannot currently be edited or deleted through the app.
The database stores only post ID, text, and timestamp. This does not guarantee
network anonymity: hosts and networks may retain connection logs. Avoid
posting identifying details.

The optional AI summary sends up to ten recent public post texts to OpenAI only
when someone requests a summary. The API key stays on the server; the app asks
OpenAI not to store the response, while provider abuse-monitoring retention may
still apply. See the in-app Privacy Policy.

For the deployment settings and release gates, see the
[application setup guide](app/README.md#privacy-and-deployment). The live demo
is read-only; posting is disabled in the hosted environment.
