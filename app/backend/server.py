import os
import json
import time
from pathlib import Path

import psycopg
from flask import Flask, g, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from .database import connection
from .security import client_address, client_hash, proxy_networks

SCHEMA = """
CREATE TABLE IF NOT EXISTS posts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""
REPORT_REASONS = ("spam", "harassment", "personal_information")


def create_app(database_url=None, *, settings=None):
    app = Flask(__name__, static_folder=None)
    environment = os.environ.get('APP_ENV', 'production')
    if environment not in ('local', 'production'):
        raise RuntimeError('APP_ENV must be local or production.')
    production = environment == 'production'
    app.config.update(
        DATABASE_URL=database_url or os.environ.get("DATABASE_URL"),
        MAX_CONTENT_LENGTH=8192,
        LIMITER_HASH_KEY=os.environ.get('LIMITER_HASH_KEY', ''),
        PRODUCTION=production,
        PUBLIC_POSTING_ENABLED=os.environ.get('PUBLIC_POSTING_ENABLED', 'false' if production else 'true') == 'true',
        TRUSTED_PROXY_HOPS=int(os.environ.get('TRUSTED_PROXY_HOPS', '0')),
        TRUSTED_PROXY_NETWORKS=proxy_networks(os.environ.get('TRUSTED_PROXY_CIDRS', '')),
        PROXY_CONTRACT_VERIFIED=os.environ.get('PROXY_CONTRACT_VERIFIED', 'false') == 'true',
    )
    app.config.update(settings or {})
    if not app.config["DATABASE_URL"]:
        raise RuntimeError("Set DATABASE_URL to a PostgreSQL connection URL.")
    if len(app.config['LIMITER_HASH_KEY']) < 32:
        raise RuntimeError('Set LIMITER_HASH_KEY to a random secret of at least 32 characters.')
    if app.config['TRUSTED_PROXY_HOPS'] < 0 or app.config['TRUSTED_PROXY_HOPS'] > 10:
        raise RuntimeError('TRUSTED_PROXY_HOPS must be between zero and ten.')
    if app.config['PRODUCTION'] and app.config['PUBLIC_POSTING_ENABLED'] and (not app.config['TRUSTED_PROXY_HOPS'] or not app.config['TRUSTED_PROXY_NETWORKS'] or not app.config['PROXY_CONTRACT_VERIFIED']):
        raise RuntimeError('Verify and configure trusted proxies before enabling public posting.')

    def connect():
        return connection(app.config['DATABASE_URL'], runtime=True)

    @app.before_request
    def start_timer():
        g.started_at = time.monotonic()

    def serialize(post):
        return {
            "id": str(post["id"]),
            "body": post["body"],
            "created_at": post["created_at"].isoformat(),
        }

    @app.get("/api/posts")
    def list_posts():
        before = request.args.get("before")
        if before is not None and (len(before) > 19 or not before.isascii() or not before.isdigit() or not 0 < int(before) < 2**63):
            return jsonify(error="Invalid page cursor."), 400
        query = request.args.get("q", "").strip()
        if len(query) > 100:
            return jsonify(error="Search text must be 100 characters or fewer."), 400
        with connect() as connection:
            if query and before:
                rows = connection.execute(
                    "SELECT id, body, created_at FROM posts WHERE position(lower(%s) in lower(body)) > 0 AND id < %s ORDER BY id DESC LIMIT 21",
                    (query, int(before)),
                ).fetchall()
            elif query:
                rows = connection.execute(
                    "SELECT id, body, created_at FROM posts WHERE position(lower(%s) in lower(body)) > 0 ORDER BY id DESC LIMIT 21",
                    (query,),
                ).fetchall()
            elif before:
                rows = connection.execute(
                    "SELECT id, body, created_at FROM posts WHERE id < %s ORDER BY id DESC LIMIT 21",
                    (int(before),),
                ).fetchall()
            else:
                rows = connection.execute(
                    "SELECT id, body, created_at FROM posts ORDER BY id DESC LIMIT 21"
                ).fetchall()
        posts = rows[:20]
        return jsonify(posts=[serialize(post) for post in posts], next_cursor=str(posts[-1]["id"]) if len(rows) > 20 else None)

    @app.post("/api/posts")
    def create_post():
        if not app.config['PUBLIC_POSTING_ENABLED']:
            return jsonify(error='Posting is temporarily paused.'), 503, {'Retry-After': '60'}
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {"body"} or not isinstance(data.get("body"), str):
            return jsonify(error="Send a JSON object with one text field: body."), 400
        body = data["body"].strip()
        if not body or len(body) > 1000 or "\x00" in body:
            return jsonify(error="Write between 1 and 1,000 characters."), 400
        try:
            identity = client_hash(request, app.config)
        except ValueError:
            return jsonify(error='Unable to verify this connection. Please try again.'), 503, {'Retry-After': '60'}
        with connect() as connection:
            post = connection.execute(
                'SELECT * FROM unsaid_private.submit_post(%s,%s)', (identity, body)
            ).fetchone()
        if post['status'] != 201:
            message = 'Too many posts. Please wait before trying again.' if post['status'] == 429 else 'Posting is temporarily paused because this space has reached a safety limit.'
            return jsonify(error=message), post['status'], {'Retry-After': str(post['retry_after'])}
        return jsonify(serialize(post)), 201

    @app.post("/api/posts/<int:post_id>/reports")
    def report_post(post_id):
        if not app.config['PUBLIC_POSTING_ENABLED']:
            return jsonify(error='Reporting is temporarily paused.'), 503, {'Retry-After': '60'}
        if not 0 < post_id < 2**63:
            return jsonify(error="Thought not found."), 404
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) != {"reason"} or data["reason"] not in REPORT_REASONS:
            return jsonify(error="Choose a valid report reason."), 400
        try:
            client_address(request, app.config)
        except ValueError:
            return jsonify(error='Unable to verify this connection. Please try again.'), 503, {'Retry-After': '60'}
        with connect() as connection:
            accepted = connection.execute(
                'SELECT unsaid_private.submit_report(%s,%s) AS accepted', (post_id, data["reason"])
            ).fetchone()['accepted']
        if not accepted:
            return jsonify(error="Thought not found."), 404
        return jsonify(status="accepted"), 202

    @app.get("/api/health")
    def health():
        with connect() as connection:
            connection.execute("SELECT 1 FROM posts LIMIT 1")
        return jsonify(status="ok")

    @app.errorhandler(psycopg.Error)
    def database_error(error):
        # Connection strings and submitted text must never enter application logs.
        app.logger.error("Database request failed (%s)", type(error).__name__)
        g.database_failed = True
        return jsonify(error="Posts are temporarily unavailable. Please try again."), 503

    @app.errorhandler(HTTPException)
    def http_error(error):
        return jsonify(error="Your post is too large." if error.code == 413 else error.description), error.code

    @app.after_request
    def security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        if app.config['PRODUCTION']:
            response.headers['Strict-Transport-Security'] = 'max-age=31536000'
        elapsed = min(600000, max(0, (time.monotonic()-getattr(g, 'started_at', time.monotonic()))*1000))
        app.logger.info(json.dumps({'event': 'request', 'status': response.status_code, 'elapsed_ms': round(elapsed, 2)}))
        if not getattr(g, 'database_failed', False):
            try:
                with connect() as database:
                    database.execute('SELECT unsaid_private.record_metric(%s,%s)', (response.status_code, elapsed))
            except psycopg.Error:
                app.logger.warning('Aggregate metrics unavailable')
        return response

    dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"

    @app.get("/privacy")
    @app.get("/terms")
    @app.get("/")
    def index():
        return send_from_directory(dist, "index.html")

    @app.get("/feed")
    def newsfeed():
        return send_from_directory(dist, "index.html")

    @app.get("/assets/<path:filename>")
    def assets(filename):
        return send_from_directory(dist / "assets", filename)

    return app
