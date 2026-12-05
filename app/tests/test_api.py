import os
import json
import re
import threading
from io import BytesIO
from urllib.request import Request, urlopen
from werkzeug.serving import make_server
import sys
import unittest
from pathlib import Path
from click.testing import CliRunner
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import psycopg
from support import app_for as create_app, prepare_database, reset_database
from backend.manage import cli


class PostApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.admin, cls.url, cls.moderator = prepare_database()
        cls.app = create_app(cls.url)
        cls.app.config["TESTING"] = True

    def setUp(self):
        reset_database(self.admin)
        self.client = self.app.test_client()

    def test_page_views_are_daily_aggregates_without_paths_or_queries(self):
        headers = {'Accept': 'text/html'}
        for path, status in (('/', 200), ('/feed?q=private-search', 200), ('/feed', 200),
                             ('/terms', 200), ('/privacy', 200), ('/missing', 404),
                             ('/api/posts', 200)):
            with self.subTest(path=path):
                with self.client.get(path, headers=headers) as response:
                    self.assertEqual(response.status_code, status)
        with psycopg.connect(self.moderator) as database:
            rows = database.execute(
                'SELECT page, views FROM unsaid_private.page_views '
                'WHERE day=CURRENT_DATE ORDER BY page'
            ).fetchall()
            columns = database.execute(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema='unsaid_private' AND table_name='page_views' ORDER BY ordinal_position"
            ).fetchall()
        self.assertEqual(rows, [
            ('feed', 2), ('home', 1), ('not_found', 1), ('privacy', 1), ('terms', 1),
        ])
        self.assertEqual([column[0] for column in columns], ['day', 'page', 'views'])
        report = CliRunner().invoke(cli, ['analytics'], env={'MODERATOR_DATABASE_URL': self.moderator})
        self.assertEqual(report.exit_code, 0, report.output)
        analytics = json.loads(report.output)
        self.assertEqual(analytics['total_page_views'], 6)
        self.assertEqual(analytics['views_by_page']['feed'], 2)

    def test_post_persists_across_application_instances_and_has_no_identity(self):
        response = self.client.post("/api/posts", json={"body": "  A little courage today.  "})
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json["body"], "A little courage today.")
        self.assertEqual(set(response.json), {"id", "body", "created_at"})
        self.assertNotIn("Set-Cookie", response.headers)
        other_client = create_app(self.url).test_client()
        self.assertEqual(other_client.get("/api/posts").json["posts"], [response.json])
        with psycopg.connect(self.url) as connection:
            columns = connection.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'posts'").fetchall()
        self.assertEqual({column[0] for column in columns}, {"id", "body", "created_at"})

    def test_ai_summary_is_optional_bounded_private_and_rate_limited(self):
        self.assertFalse(self.client.get('/api/summary').json['enabled'])
        self.assertEqual(self.client.post('/api/summary').status_code, 503)
        for number in range(12):
            result = self.client.post(
                '/api/posts', json={'body': f'Synthetic thought {number}'},
                environ_overrides={'REMOTE_ADDR': f'192.0.2.{number + 1}'},
            )
            self.assertEqual(result.status_code, 201)

        ai_client = create_app(self.url, OPENAI_API_KEY='test-secret').test_client()
        self.assertTrue(ai_client.get('/api/summary').json['enabled'])
        captured = {}

        def fake_provider(request, timeout):
            captured['authorization'] = request.get_header('Authorization')
            captured['payload'] = json.loads(request.data)
            captured['timeout'] = timeout
            return BytesIO(json.dumps({'output': [{'type': 'message', 'content': [
                {'type': 'output_text', 'text': 'People are sharing small acts of courage.'},
            ]}]}).encode())

        with patch('backend.server.urlopen', side_effect=fake_provider) as provider:
            response = ai_client.post('/api/summary', environ_overrides={'REMOTE_ADDR': '198.51.100.10'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json['summary'], 'People are sharing small acts of courage.')
            blocked = ai_client.post('/api/summary', environ_overrides={'REMOTE_ADDR': '198.51.100.10'})
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(provider.call_count, 1)
        self.assertEqual(captured['authorization'], 'Bearer test-secret')
        self.assertEqual(captured['timeout'], 15)
        self.assertFalse(captured['payload']['store'])
        self.assertEqual(captured['payload']['model'], 'gpt-5.4-mini')
        posts = captured['payload']['input'][1]['content'][0]['text']
        self.assertEqual(posts.count('Synthetic thought '), 10)
        self.assertNotIn('198.51.100.10', json.dumps(captured['payload']))

    def test_ai_summary_provider_failure_is_redacted_and_limited(self):
        from urllib.error import URLError
        self.client.post('/api/posts', json={'body': 'A synthetic public post.'})
        ai_client = create_app(self.url, OPENAI_API_KEY='test-secret').test_client()
        with patch('backend.server.urlopen', side_effect=URLError('provider unavailable')):
            response = ai_client.post('/api/summary', environ_overrides={'REMOTE_ADDR': '198.51.100.11'})
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('test-secret', response.get_data(as_text=True))

    def test_newest_first_pagination_has_no_gaps_or_duplicates(self):
        ids = []
        for number in range(23):
            result = self.client.post("/api/posts", json={"body": f"Synthetic thought {number}"}, environ_overrides={'REMOTE_ADDR': f'192.0.2.{number+1}'})
            self.assertEqual(result.status_code, 201)
            ids.append(result.json["id"])
        first = self.client.get("/api/posts").json
        second = self.client.get(f"/api/posts?before={first['next_cursor']}").json
        self.assertEqual(len(first["posts"]), 20)
        self.assertEqual([post["id"] for post in first["posts"] + second["posts"]], ids[::-1])
        self.assertIsNone(second["next_cursor"])

    def test_newsfeed_search_is_case_insensitive_literal_and_paginated(self):
        thoughts = ["A Quiet Morning", "quiet courage", "100% honest", "a different day"]
        for number, body in enumerate(thoughts):
            result = self.client.post('/api/posts', json={'body': body}, environ_overrides={'REMOTE_ADDR': f'192.0.2.{number + 1}'})
            self.assertEqual(result.status_code, 201)

        results = self.client.get('/api/posts?q=QUIET').json['posts']
        self.assertEqual([post['body'] for post in results], ['quiet courage', 'A Quiet Morning'])
        self.assertEqual([post['body'] for post in self.client.get('/api/posts?q=%25').json['posts']], ['100% honest'])
        self.assertEqual(self.client.get("/api/posts?q=' OR 1=1 --").json['posts'], [])
        self.assertEqual(self.client.get('/api/posts?q=missing').json['posts'], [])
        self.assertEqual(self.client.get('/api/posts?q=' + 'x' * 101).status_code, 400)

        for number in range(23):
            result = self.client.post('/api/posts', json={'body': f'common thought {number}'}, environ_overrides={'REMOTE_ADDR': f'198.51.100.{number + 1}'})
            self.assertEqual(result.status_code, 201)
        first = self.client.get('/api/posts?q=common').json
        second = self.client.get(f"/api/posts?q=common&before={first['next_cursor']}").json
        self.assertEqual(len(first['posts']), 20)
        self.assertEqual([post['id'] for post in first['posts'] + second['posts']], [str(number) for number in range(27, 4, -1)])
        self.assertIsNone(second['next_cursor'])

    def test_invalid_content_is_rejected_and_not_stored(self):
        for body in [None, [], {}, {"body": None}, {"body": 5}, {"body": ""}, {"body": " \n\t "}, {"body": "x" * 1001}, {"body": "a\x00b"}, {"body": "hello", "author": "name"}]:
            with self.subTest(body=body):
                response = self.client.post("/api/posts", json=body)
                self.assertEqual(response.status_code, 400)
                self.assertIn("error", response.json)
        self.assertEqual(self.client.get("/api/posts").json["posts"], [])
        self.assertEqual(self.client.post("/api/posts", data="not json", content_type="application/json").status_code, 400)
        self.assertEqual(self.client.post("/api/posts", json={"body": "x" * 9000}).status_code, 413)

    def test_normalization_precedes_length_validation_and_persistence(self):
        content = "🌱" * 1000
        response = self.client.post(
            "/api/posts",
            data=json.dumps({"body": " \n\t" + content + "\t "}, ensure_ascii=False),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json["body"], content)
        rejected = self.client.post(
            "/api/posts",
            data=json.dumps({"body": " " + content + "x "}, ensure_ascii=False),
            content_type="application/json",
        )
        self.assertEqual(rejected.status_code, 400)
        stored = create_app(self.url).test_client().get("/api/posts").json["posts"]
        self.assertEqual(stored, [response.json])

    def test_unicode_boundary_and_sql_content_are_plain_text(self):
        content = "🌱" * 1000
        self.assertEqual(self.client.post("/api/posts", json={"body": content}, content_type="application/json").status_code, 413)
        # A browser sends UTF-8 rather than JSON's optional ASCII escaping.
        response = self.client.post("/api/posts", data='{"body":"' + content + '"}', content_type="application/json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json["body"], content)
        attack = "<script>alert('x')</script>'; DROP TABLE posts; --"
        self.assertEqual(self.client.post("/api/posts", json={"body": attack}).status_code, 201)
        self.assertEqual(self.client.get("/api/posts").json["posts"][0]["body"], attack)

    def test_invalid_cursors_and_unavailable_database(self):
        for cursor in ["0", "-1", "abc", "9223372036854775808", "1%27", "%D9%A1", "1" * 5000]:
            self.assertEqual(self.client.get(f"/api/posts?before={cursor}").status_code, 400)
        dead = create_app("postgresql://unused:unused@127.0.0.1:1/missing?connect_timeout=1").test_client()
        response = dead.get("/api/posts")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(set(response.json), {"error"})
        self.assertNotIn("unused", response.get_data(as_text=True))

    def test_live_http_serves_built_app_and_posting_flow(self):
        server = make_server("127.0.0.1", 0, self.app)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            with urlopen(base, timeout=5) as response:
                html = response.read().decode()
                self.assertIn('<div id="root">', html)
            assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
            self.assertTrue(any(asset.endswith(".js") for asset in assets))
            self.assertTrue(any(asset.endswith(".css") for asset in assets))
            for asset in assets:
                with urlopen(base + asset, timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertGreater(len(response.read()), 0)
            with urlopen(base + "/api/health", timeout=5) as response:
                self.assertEqual(json.load(response), {"status": "ok"})
            request = Request(base + "/api/posts", data=json.dumps({"body": "Synthetic HTTP thought"}).encode(), headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=5) as response:
                self.assertEqual(response.status, 201)
                post = json.load(response)
            with urlopen(base + "/api/posts", timeout=5) as response:
                self.assertEqual(json.load(response)["posts"], [post])
        finally:
            server.shutdown()
            worker.join(timeout=5)
            server.server_close()

    def test_health_and_security_headers(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.json, {"status": "ok"})
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
