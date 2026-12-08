"""Run release security checks without treating unavailable scanners as success."""
import argparse
from pathlib import Path
import shutil
import subprocess
import sys

APP = Path(__file__).resolve().parents[1]
REPO = APP.parent


def checks(python, source_only=False, image="unsaid:security"):
    commands = [
        ("npm dependency audit (including build tools)", ["npm", "audit", "--audit-level=low"]),
        ("runtime Python lock audit", [python, "-m", "pip_audit", "--strict", "--disable-pip", "--no-deps", "-r", "backend/requirements.txt"]),
        ("installed Python environment audit", [python, "-m", "pip_audit", "--strict"]),
        ("backend static security", [python, "-m", "bandit", "-r", "backend", "-x", "backend/.venv"]),
        ("Git history secrets", ["gitleaks", "git", "--redact", "--no-banner", "--gitleaks-ignore-path", str(APP / ".gitleaksignore"), str(REPO)]),
        ("working tree secrets", ["trivy", "fs", "--scanners", "secret", "--exit-code", "1", "--skip-dirs", "node_modules,.venv,.venv-win312,.venv-windows,backend/.venv,.runtime,frontend/dist,frontend/.desloppify,backend/.desloppify", str(APP)]),
    ]
    if not source_only:
        commands.extend([
            ("runtime image vulnerabilities", ["trivy", "image", "--scanners", "vuln,secret", "--severity", "LOW,MEDIUM,HIGH,CRITICAL", "--exit-code", "1", image]),
            ("runtime isolation", ["docker", "run", "--rm", "--network", "none", "--read-only", "--entrypoint", "python", image, "-c", "import os,shutil,importlib.util; assert os.getuid()!=0; assert shutil.which('node') is None; assert shutil.which('npm') is None; assert importlib.util.find_spec('pip') is None"]),
        ])
    return commands


def run_check(name, command):
    if shutil.which(command[0]) is None:
        print(f"FAIL {name}: required executable unavailable: {command[0]}", flush=True)
        return False
    print(f"RUN {name}", flush=True)
    try:
        result = subprocess.run(command, cwd=APP, check=False, timeout=600)
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"FAIL {name}: {type(error).__name__}", flush=True)
        return False
    passed = result.returncode == 0
    print(f"{'PASS' if passed else 'FAIL'} {name}", flush=True)
    return passed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-only", action="store_true", help="Explicit partial scan: omit image checks; never a release pass.")
    parser.add_argument("--image", default="unsaid:security", help="Previously built final runtime image to scan.")
    args = parser.parse_args(argv)
    results = [run_check(name, command) for name, command in checks(sys.executable, args.source_only, args.image)]
    print("PARTIAL source-only scan; image checks NOT RUN" if args.source_only else "Full security scan finished", flush=True)
    print(f"Passed {sum(results)}/{len(results)} checks", flush=True)
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
