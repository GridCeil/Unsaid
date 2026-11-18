# for fun website spec

Every requirement is a row with an id. Agents build against approved rows; commits cite the ids they serve. `pullboard spec check` lints this file.

Statuses: approved = decided · draft = proposed · pending = open question · fact = true today · wont = won't build, decided and kept · retired = no longer applies, kept. Ids are permanent: never delete or renumber a row. Tiers: must · aim.

Write each requirement as one row under its section, in this format. The fence keeps the example out of the spec, so no placeholder id is ever committed; your own rows go below, outside it.

```text
- G1 [draft, must] The first thing the client needs, in one line. | gate: the test that proves it
- K1 [draft, must] A constraint, e.g. runs locally with no account. | gate: review
```

## G · Goals: what the client asked for
- G1 [approved, must] Build a responsive anonymous posting website using React, a Flask JSON API, and PostgreSQL. Visitors can publish text posts without accounts and browse newest posts; posts expose no author identity. Include input validation, loading and error states, and local setup instructions. | gate: review
- G2 [draft, must] Rate-limit POST /api/posts to five valid posting attempts per client address per rolling 60 seconds in the current single-process server. Return HTTP 429 with a JSON error and Retry-After; retain the draft in the UI. Do not persist raw client addresses, do not trust forwarded headers, bound and expire in-memory limiter state, and document single-process and shared-network limitations. Cover expiry and concurrent requests in automated tests. | gate: review
- G3 [draft, must] Implement the security plan approved in chat on 2026-11-18: Render with managed PostgreSQL; shared atomic rolling posting limits of 5/minute and 30/hour per hashed client, 100 successful posts/minute globally, one-hour limiter expiry and 100000-client bound; trusted-proxy validation and fail-closed behavior; atomic caps of 100000 posts or 100 MiB UTF-8 bodies that pause writes; separate migration/runtime/moderation roles; private moderation and security-status commands with 90-day audit retention; protected local credentials, backup-preserving migration and credential rotation; patched and locked dependencies with unresolved advisories explicitly gated; isolated nonroot runtime, timeouts, aggregate privacy-preserving metrics, HTTPS/private database deployment checks, daily seven-day backups and monthly restore drills; negative, concurrent, browser, privilege, dependency, container, secret and load checks; evidence-based security report and independent verification. Preserve anonymous posting, existing posts and response fields. Do not publish or purchase hosting. | gate: Security integration and browser checks, dependency/container/secret scans, independent review; external deployment checks explicitly pending until staged

## K · Constraints
