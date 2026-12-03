"""Read-only HTTPS/header checks; does not certify proxy identity or database privacy."""
import argparse
import json
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def inspect(base):
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise ValueError("Supply an HTTPS origin without credentials, path, query or fragment")
    opener = urllib.request.build_opener(NoRedirect)
    origin = base.rstrip("/")
    for path in ("/", "/api/health", "/api/posts?before=invalid"):
        try:
            response = opener.open(origin + path, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        expected = 400 if "before=" in path else 200
        if response.status != expected:
            raise ValueError(f"{path}: expected status {expected}, received {response.status}")
        headers = response.headers
        if headers.get("X-Content-Type-Options") != "nosniff" or headers.get("Referrer-Policy") != "no-referrer":
            raise ValueError(f"{path}: required security headers missing")
        if "frame-ancestors 'none'" not in headers.get("Content-Security-Policy", ""):
            raise ValueError(f"{path}: frame protection missing")
        if path.startswith("/api/") and headers.get("Cache-Control") != "no-store":
            raise ValueError(f"{path}: API cache protection missing")
        response.close()
    http_url = urllib.parse.urlunsplit(("http", parsed.netloc, "/", "", ""))
    try:
        response = opener.open(http_url, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    target = urllib.parse.urlsplit(urllib.parse.urljoin(http_url, response.headers.get("Location", "")))
    if response.status not in (301, 302, 307, 308) or target.scheme != "https" or target.netloc != parsed.netloc:
        raise ValueError("HTTP must redirect to HTTPS on the same origin")
    response.close()
    return {"https_headers": "passed", "proxy_spoofing": "NOT VERIFIED", "private_database": "NOT VERIFIED", "backup_restore": "NOT VERIFIED", "release_ready": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    args = parser.parse_args()
    try:
        print(json.dumps(inspect(args.origin), indent=2))
    except (ValueError, OSError, urllib.error.URLError) as error:
        print(json.dumps({"https_headers": "failed", "error": type(error).__name__, "release_ready": False}))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
