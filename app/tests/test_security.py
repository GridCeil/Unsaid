import concurrent.futures
import hashlib
import hmac
import json
import os
import unittest
from unittest.mock import patch

import psycopg
from click.testing import CliRunner

from support import HASH_KEY, MODERATOR_PASSWORD, WEB_PASSWORD, app_for, prepare_database, reset_database
from backend.manage import cli, migrate_database
from backend.security import proxy_networks


class SecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.admin, cls.web, cls.moderator = prepare_database()

    def setUp(self):
        reset_database(self.admin)
        self.app = app_for(self.web)
        self.client = self.app.test_client()

    def post(self, address='192.0.2.1', body='Synthetic security thought', client=None, headers=None):
        return (client or self.client).post('/api/posts', json={'body': body}, environ_overrides={'REMOTE_ADDR': address}, headers=headers or {})

    def sql(self, statement, values=None):
        with psycopg.connect(self.admin) as database:
            result = database.execute(statement, values)
            return result.fetchall() if result.description else None

    def test_rolling_minute_shared_across_apps_and_spoofed_headers(self):
        second = app_for(self.web).test_client()
        for index in range(5):
            self.assertEqual(self.post(client=second if index % 2 else self.client).status_code, 201)
        blocked = self.post(headers={'X-Forwarded-For': '198.51.100.5'})
        self.assertEqual(blocked.status_code, 429)
        self.assertTrue(1 <= int(blocked.headers['Retry-After']) <= 60)
        self.assertEqual(self.post(address='192.0.2.2').status_code, 201)
        self.sql("UPDATE unsaid_private.clients SET attempts=ARRAY(SELECT t - INTERVAL '61 seconds' FROM unnest(attempts) t)")
        self.assertEqual(self.post().status_code, 201)

    def test_hour_limit_expires_without_losing_posts(self):
        for batch in range(6):
            for _ in range(5):
                self.assertEqual(self.post().status_code, 201)
            self.sql("UPDATE unsaid_private.clients SET attempts=ARRAY(SELECT t - INTERVAL '61 seconds' FROM unnest(attempts) t)")
        result = self.post()
        self.assertEqual(result.status_code, 429)
        self.assertGreater(int(result.headers['Retry-After']), 3000)
        self.sql("UPDATE unsaid_private.clients SET touched_at=clock_timestamp()-INTERVAL '61 minutes'")
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(self.sql('SELECT count(*) FROM posts')[0][0], 31)

    def test_global_limit_counts_successes_not_invalid_posts(self):
        for _ in range(10):
            self.assertEqual(self.post(body='').status_code, 400)
        for number in range(100):
            self.assertEqual(self.post(address=f'192.0.2.{number+1}').status_code, 201)
        response = self.post(address='198.51.100.1')
        self.assertEqual(response.status_code, 429)
        self.assertTrue(1 <= int(response.headers['Retry-After']) <= 60)
        self.sql("UPDATE unsaid_private.capacity SET successes=ARRAY(SELECT t-INTERVAL '61 seconds' FROM unnest(successes) t)")
        self.assertEqual(self.post(address='198.51.100.1').status_code, 201)

    def test_concurrent_workers_cannot_overrun_client_limit(self):
        def submit(_):
            return self.post(client=app_for(self.web).test_client()).status_code
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as workers:
            statuses = list(workers.map(submit, range(10)))
        self.assertEqual(statuses.count(201), 5)
        self.assertEqual(statuses.count(429), 5)
        self.assertEqual(self.sql('SELECT count(*) FROM posts')[0][0], 5)

    def test_capacity_unicode_bytes_and_concurrent_count(self):
        self.sql('UPDATE unsaid_private.capacity SET max_bytes=4')
        self.assertEqual(self.post(body='🌱').status_code, 201)
        self.assertEqual(self.post(body='a').status_code, 503)
        self.assertEqual(self.client.get('/api/posts').json['posts'][0]['body'], '🌱')
        self.assertEqual(self.sql('SELECT post_count,body_bytes FROM unsaid_private.capacity')[0], (1,4))
        reset_database(self.admin)
        self.sql('UPDATE unsaid_private.capacity SET max_posts=1')
        def submit(number):
            return self.post(address=f'192.0.2.{number+1}', client=app_for(self.web).test_client()).status_code
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as workers:
            statuses = list(workers.map(submit, range(5)))
        self.assertEqual(statuses.count(201), 1)
        self.assertEqual(statuses.count(503), 4)
        self.assertEqual(self.sql('SELECT count(*) FROM unsaid_private.clients')[0][0], 5)

    def test_bounded_client_state_and_expiry(self):
        self.sql('UPDATE unsaid_private.capacity SET max_clients=1')
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(self.post(address='192.0.2.2').status_code, 503)
        self.sql("UPDATE unsaid_private.clients SET touched_at=clock_timestamp()-INTERVAL '61 minutes'")
        self.assertEqual(self.post(address='192.0.2.2').status_code, 201)
        self.assertEqual(self.sql('SELECT count(*) FROM unsaid_private.clients')[0][0], 1)

    def test_invalid_requests_consume_no_client_attempts(self):
        for value in ('', 'x'*1001, '\x00', '  '):
            self.assertEqual(self.post(body=value).status_code, 400)
        self.assertEqual(self.sql('SELECT count(*) FROM unsaid_private.clients')[0][0], 0)
        self.assertEqual(self.client.post('/api/posts', data='x'*8193, content_type='application/json').status_code, 413)

    def test_runtime_cannot_bypass_functions_or_read_private_state(self):
        denied = ["INSERT INTO posts(body) VALUES('bypass')", 'DELETE FROM posts', 'DROP TABLE posts',
                  'CREATE ROLE attacker', 'CREATE DATABASE attacker', 'SELECT * FROM unsaid_private.clients',
                  'UPDATE unsaid_private.capacity SET max_posts=9999999',
                  "SELECT unsaid_private.remove_post(1,'attacker','bypass')", 'CREATE TABLE public.attacker(id INTEGER)']
        for statement in denied:
            with self.subTest(statement=statement):
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    with psycopg.connect(self.web, autocommit=True) as database:
                        database.execute(statement)
        with psycopg.connect(self.web) as database:
            flags = database.execute('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user').fetchone()
            self.assertEqual(flags, (False,False,False))
            self.assertEqual(database.execute('SHOW statement_timeout').fetchone()[0], '3s')
        self.assertEqual(app_for(self.admin).test_client().get('/api/posts').status_code, 503)

    def test_moderator_deletion_accounting_audit_and_expiry(self):
        post = self.post(body='🌱 private test text').json
        with psycopg.connect(self.moderator) as database:
            self.assertTrue(database.execute("SELECT unsaid_private.remove_post(%s,'test operator','synthetic abuse')", (int(post['id']),)).fetchone()[0])
        self.assertEqual(self.client.get('/api/posts').json['posts'], [])
        self.assertEqual(self.sql('SELECT post_count,body_bytes FROM unsaid_private.capacity')[0], (0,0))
        self.assertEqual(self.sql('SELECT post_id,operator,reason FROM unsaid_private.moderation')[0], (int(post['id']), 'test operator', 'synthetic abuse'))
        with self.assertRaises(psycopg.errors.InsufficientPrivilege):
            with psycopg.connect(self.moderator) as database:
                database.execute('DELETE FROM posts')
        self.sql("UPDATE unsaid_private.moderation SET created_at=clock_timestamp()-INTERVAL '91 days'")
        with psycopg.connect(self.moderator) as database:
            database.execute('SELECT unsaid_private.prune_security()')
        self.assertEqual(self.sql('SELECT count(*) FROM unsaid_private.moderation')[0][0], 0)

    def test_post_reports_validate_deduplicate_and_stay_private(self):
        post = self.post(body='Synthetic reported thought').json
        post_id = post['id']
        path = f'/api/posts/{post_id}/reports'
        for payload in ([], {}, {'reason': []}, {'reason': 'unknown'}, {'reason': 'spam', 'note': 'extra'}):
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post(path, json=payload).status_code, 400)
        self.assertEqual(self.client.post('/api/posts/999999/reports', json={'reason': 'spam'}).status_code, 404)

        for _ in range(2):
            response = self.client.post(path, json={'reason': 'spam'})
            self.assertEqual(response.status_code, 202)
            self.assertEqual(response.json, {'status': 'accepted'})
        self.assertEqual(self.client.get('/api/posts').json['posts'], [post])
        self.assertEqual(self.client.get(path).status_code, 405)
        with psycopg.connect(self.web, autocommit=True) as database:
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                database.execute('SELECT * FROM unsaid_private.reports')
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                database.execute('UPDATE unsaid_private.reports SET reviewed_at = now()')

        runner = CliRunner()
        with patch.dict(os.environ, {'MODERATOR_DATABASE_URL': self.moderator}):
            listed = runner.invoke(cli, ['list-reports'])
            self.assertEqual(listed.exit_code, 0, listed.output)
            reports = json.loads(listed.output)
            self.assertEqual(len(reports), 1)
            self.assertEqual(set(reports[0]), {'post_id', 'reason', 'created_at', 'body'})
            self.assertEqual((str(reports[0]['post_id']), reports[0]['reason'], reports[0]['body']), (post_id, 'spam', post['body']))

            dismissed = runner.invoke(cli, ['dismiss-report', post_id, 'spam'])
            self.assertEqual(dismissed.exit_code, 0, dismissed.output)
            self.assertEqual(self.client.post(path, json={'reason': 'spam'}).status_code, 202)
            self.assertEqual(json.loads(runner.invoke(cli, ['list-reports']).output), [])

    def test_migration_preserves_posts_and_recounts(self):
        post = self.post().json
        migrate_database(self.admin, WEB_PASSWORD, MODERATOR_PASSWORD)
        self.assertEqual(self.client.get('/api/posts').json['posts'], [post])
        self.assertEqual(self.sql('SELECT post_count FROM unsaid_private.capacity')[0][0], 1)
        with self.assertRaises(ValueError):
            migrate_database(self.web, WEB_PASSWORD, MODERATOR_PASSWORD)

    def test_proxy_contract_ignores_forged_prefix_and_rejects_untrusted_peer(self):
        client = app_for(self.web, TRUSTED_PROXY_HOPS=1, TRUSTED_PROXY_NETWORKS=proxy_networks('10.0.0.0/8')).test_client()
        for index in range(5):
            self.assertEqual(self.post(address='10.0.0.1', client=client, headers={'X-Forwarded-For': f'203.0.113.{index+1}, 192.0.2.1'}).status_code, 201)
        self.assertEqual(self.post(address='10.0.0.1', client=client, headers={'X-Forwarded-For': '203.0.113.99, 192.0.2.1'}).status_code, 429)
        self.assertEqual(self.post(address='198.51.100.1', client=client, headers={'X-Forwarded-For':'192.0.2.2'}).status_code, 503)
        self.assertEqual(self.post(address='10.0.0.1', client=client).status_code, 503)
        with self.assertRaises(ValueError):
            proxy_networks('0.0.0.0/0')

    def test_ipv4_mapped_addresses_share_limits_and_no_raw_ip_is_stored(self):
        for _ in range(5):
            self.assertEqual(self.post(address='::ffff:192.0.2.1').status_code, 201)
        self.assertEqual(self.post().status_code, 429)
        expected = hmac.new(HASH_KEY.encode(), b'192.0.2.1', hashlib.sha256).hexdigest()
        self.assertEqual(self.sql('SELECT client_hash FROM unsaid_private.clients'), [(expected,)])
        self.assertEqual(set(self.client.get('/api/posts').json['posts'][0]), {'id','body','created_at'})

    def test_production_paused_and_database_failure_closed(self):
        paused = app_for(self.web, PRODUCTION=True, PUBLIC_POSTING_ENABLED=False).test_client()
        self.assertEqual(self.post(client=paused).status_code, 503)
        with self.assertRaises(RuntimeError):
            app_for(self.web, PRODUCTION=True, PUBLIC_POSTING_ENABLED=True)
        unavailable = app_for('postgresql://unused:unused@127.0.0.1:1/missing').test_client()
        result = self.post(client=unavailable)
        self.assertEqual(result.status_code, 503)
        self.assertNotIn('unused', result.get_data(as_text=True))
        self.assertEqual(result.headers['Cache-Control'], 'no-store')
        self.assertIn("frame-ancestors 'none'", result.headers['Content-Security-Policy'])

    def test_private_status_reports_capacity_and_error_thresholds(self):
        self.sql('UPDATE unsaid_private.capacity SET max_posts=5')
        for _ in range(4):
            self.assertEqual(self.post().status_code, 201)
        self.sql("INSERT INTO unsaid_private.metrics VALUES(date_trunc('minute',clock_timestamp()),503,100,500,5) ON CONFLICT(minute,status) DO UPDATE SET requests=100")
        with patch.dict(os.environ, {'MODERATOR_DATABASE_URL':self.moderator}):
            result = CliRunner().invoke(cli, ['security-status'])
        self.assertEqual(result.exit_code, 2)
        payload = json.loads(result.output)
        self.assertIn('capacity_warning', payload['alerts'])
        self.assertIn('error_rate_warning', payload['alerts'])
        self.assertNotIn('192.0.2.1', result.output)

    def test_ai_summary_global_budget_is_shared_and_private(self):
        with psycopg.connect(self.web) as database:
            for number in range(30):
                client_hash = hashlib.sha256(f'synthetic-client-{number}'.encode()).hexdigest()
                self.assertTrue(database.execute(
                    'SELECT unsaid_private.allow_summary(%s)', (client_hash,)
                ).fetchone()[0])
            self.assertFalse(database.execute(
                "SELECT unsaid_private.allow_summary(repeat('a', 64))"
            ).fetchone()[0])
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                database.execute('SELECT * FROM unsaid_private.summary_budget')


if __name__ == '__main__':
    unittest.main()
