import os
import secrets
import sys
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.manage import migrate_database
from backend.server import create_app

WEB_PASSWORD = os.environ.get('TEST_WEB_PASSWORD') or secrets.token_urlsafe(32)
MODERATOR_PASSWORD = os.environ.get('TEST_MODERATOR_PASSWORD') or secrets.token_urlsafe(32)
HASH_KEY = os.environ.get('TEST_LIMITER_HASH_KEY') or secrets.token_urlsafe(32)


def role_url(admin, name, password):
    details = conninfo_to_dict(admin)
    details.update(user=name, password=password)
    return make_conninfo(**details)


def prepare_database():
    admin = os.environ['TEST_DATABASE_URL']
    migrate_database(admin, WEB_PASSWORD, MODERATOR_PASSWORD)
    return admin, role_url(admin, 'unsaid_web', WEB_PASSWORD), role_url(admin, 'unsaid_moderator', MODERATOR_PASSWORD)


def reset_database(admin):
    with psycopg.connect(admin) as database:
        database.execute('TRUNCATE public.posts, unsaid_private.clients, unsaid_private.metrics, unsaid_private.moderation, unsaid_private.page_views, unsaid_private.summary_clients RESTART IDENTITY CASCADE')
        database.execute("UPDATE unsaid_private.capacity SET post_count=0, body_bytes=0, max_posts=100000, max_bytes=104857600, max_clients=100000, successes='{}'")
        database.execute("UPDATE unsaid_private.summary_budget SET requests='{}'")


def app_for(url, **settings):
    return create_app(url, settings={'LIMITER_HASH_KEY': HASH_KEY, 'PRODUCTION': False, 'PUBLIC_POSTING_ENABLED': True, **settings})
