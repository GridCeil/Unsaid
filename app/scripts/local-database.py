"""Private local-runner operations. Credentials arrive only through its environment."""
import hashlib
import json
import os
import sys

import psycopg
from psycopg import sql


def connection(password):
    return psycopg.connect(host="127.0.0.1", port=int(os.environ["LOCAL_DB_PORT"]),
                            user="postgres", password=password, dbname="postgres", connect_timeout=5)


def fingerprint():
    digest = hashlib.sha256()
    count = 0
    with connection(os.environ["LOCAL_ADMIN_PASSWORD"]) as database:
        if database.execute("SELECT to_regclass('public.posts')").fetchone()[0] is None:
            return {"count": 0, "sha256": digest.hexdigest()}
        with database.cursor(name="backup_verification") as rows:
            rows.execute("SELECT id, body, created_at FROM public.posts ORDER BY id")
            for row in rows:
                digest.update(json.dumps([str(value) for value in row], ensure_ascii=False).encode())
                digest.update(b"\n")
                count += 1
    return {"count": count, "sha256": digest.hexdigest()}


def rotate():
    old = os.environ["LOCAL_ADMIN_PASSWORD"]
    new = os.environ["LOCAL_NEW_ADMIN_PASSWORD"]
    with connection(old) as database:
        database.execute(sql.SQL("ALTER ROLE postgres PASSWORD {}").format(sql.Literal(new)))
    with connection(new) as database:
        database.execute("SELECT 1")
    try:
        with connection(old):
            pass
    except psycopg.OperationalError:
        return
    raise RuntimeError("Old credentials still authenticate; check pg_hba.conf before proceeding.")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["fingerprint"]:
            print(json.dumps(fingerprint(), sort_keys=True))
        elif sys.argv[1:] == ["rotate"]:
            rotate()
        else:
            raise ValueError("Unsupported private operation.")
    except Exception as error:
        print(f"Local database operation failed ({type(error).__name__}).", file=sys.stderr)
        sys.exit(1)
