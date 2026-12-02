# Security review evidence

Review run: 2026-12-02. This report records local checks for the security implementation; it is not a production release approval.

## Automated checks

- `pullboard gate`: green after adding the Playwright mobile feed/search check and Docker health check.
- `npm run security -- --source-only`: 6/6 checks passed. `npm audit` found 0 vulnerabilities; pip-audit found no known vulnerabilities in the pinned runtime requirements or installed scan environment; Bandit found no issues; Gitleaks found no secrets in 10 scanned commits; Trivy filesystem secret scanning found no secrets.
- `trivy config app`: 1 configuration file scanned, 0 misconfigurations after adding the Docker health check. The remote checks bundle could not be reached, so Trivy used its embedded checks.
- `app/tests/newsfeed.browser.test.mjs`: exercised search, no-results, and clear-search behavior at a mobile viewport as part of the Pullboard gate.

The source-only security command explicitly omits image checks. Docker is unavailable in this environment, so the final runtime image vulnerability/secret scan and non-root/read-only runtime probe have not run.

## Deployment checks still open

No hosted service was provisioned. HTTPS behavior, trusted-proxy identity and spoofing, private database reachability, credential rotation, backup retention, restore drills, and delivered monitoring alerts require a staged deployment and remain release blockers. Keep public posting disabled until those checks pass.

## Repeatable commands

```sh
npm run security -- --source-only
trivy config app
docker build -t unsaid:security app
python app/scripts/security_check.py --image unsaid:security
```
