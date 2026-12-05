from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row


@contextmanager
def connection(url, *, runtime=False):
    with psycopg.connect(
        url,
        row_factory=dict_row,
        connect_timeout=5,
    ) as database:
        database.execute('SET LOCAL statement_timeout = 3000')
        database.execute('SET LOCAL lock_timeout = 1000')
        database.execute('SET LOCAL idle_in_transaction_session_timeout = 5000')
        if runtime:
            role = database.execute(
                'SELECT current_user AS name, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname=current_user'
            ).fetchone()
            if role['name'] != 'unsaid_web' or any(role[key] for key in ('rolsuper', 'rolcreatedb', 'rolcreaterole')):
                raise psycopg.OperationalError('Runtime database role is not restricted')
        yield database
