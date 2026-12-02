# Security review evidence

Review run: 2026-12-02. This report records local checks for the security implementation; it is not a production release approval.

## Automated checks

- Full `python scripts/security_check.py --image unsaid:security`: 8/8 checks passed. npm audit found 0 vulnerabilities; pip-audit found no known vulnerabilities in the pinned runtime requirements or installed scan environment; Bandit found no issues; Gitleaks found no secrets in 11 scanned commits; Trivy filesystem and final-image secret scans found no secrets; Trivy found 0 final-image vulnerabilities; the Docker runtime isolation probe passed.
- The scanned final image used pinned Node and Python base-image digests. Its Python runtime is Alpine 3.24.4 after `apk upgrade --no-cache`; the application dependencies installed from the locked requirements file and pip was removed from the final runtime image.
- `trivy config app`: 1 configuration file scanned, 0 misconfigurations after adding the Docker health check. The remote checks bundle could not be reached, so Trivy used its embedded checks.
- `app/tests/newsfeed.browser.test.mjs`: exercised search, no-results, and clear-search behavior at a mobile viewport as part of the green Pullboard gate.

The runtime isolation probe ran with `--network none --read-only` and verified UID 10001, and that Node, npm, and pip are absent from the runtime image. The combined security script’s 8/8 result includes both that probe and the final image scan.

## Deployment checks still open

No hosted service was provisioned. HTTPS behavior, trusted-proxy identity and spoofing, private database reachability, credential rotation, backup retention, restore drills, and delivered monitoring alerts require a staged deployment and remain release blockers. Keep public posting disabled until those checks pass.

## Repeatable commands

```sh
npm run security -- --source-only
trivy config app
docker build -t unsaid:security app
python app/scripts/security_check.py --image unsaid:security
```
