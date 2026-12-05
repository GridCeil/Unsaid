"""Private operations. Never load these credentials into the web process."""
import json
import os
from pathlib import Path

import click
import psycopg
from psycopg import sql

from .database import connection


def migrate_database(url, web_password=None, moderator_password=None):
    with connection(url) as database:
        identity = database.execute('SELECT current_user AS name, current_database() AS database').fetchone()
        if identity['name'] in ('unsaid_web', 'unsaid_moderator'):
            raise ValueError('Migration requires a separate administrative role')
        database.execute('SET LOCAL statement_timeout = 30000')
        database.execute('SELECT pg_advisory_xact_lock(70543821)')
        for role, password in (('unsaid_web', web_password), ('unsaid_moderator', moderator_password)):
            existing = database.execute(
                'SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls '
                'FROM pg_roles WHERE rolname=%s', (role,),
            ).fetchone()
            if existing:
                if any(existing[key] for key in ('rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolinherit', 'rolreplication', 'rolbypassrls')):
                    raise ValueError('Application roles must have restricted role attributes')
                if database.execute('SELECT 1 FROM pg_auth_members WHERE member=%s LIMIT 1', (existing['oid'],)).fetchone():
                    raise ValueError('Application roles must not have inherited role memberships')
                if database.execute('SELECT 1 FROM pg_class WHERE relowner=%s LIMIT 1', (existing['oid'],)).fetchone():
                    raise ValueError('Application roles must not own database objects')
            else:
                if not password or len(password) < 32:
                    raise ValueError('New database roles require passwords of at least 32 characters')
                database.execute(sql.SQL(
                    'CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE '
                    'NOINHERIT NOREPLICATION NOBYPASSRLS'
                ).format(sql.Identifier(role), sql.Literal(password)))
            database.execute(sql.SQL('ALTER ROLE {} SET statement_timeout = 3000').format(sql.Identifier(role)))
            database.execute(sql.SQL('ALTER ROLE {} SET lock_timeout = 1000').format(sql.Identifier(role)))
        database.execute('REVOKE CREATE ON SCHEMA public FROM PUBLIC, unsaid_web, unsaid_moderator')
        database.execute(sql.SQL('REVOKE CREATE, TEMPORARY ON DATABASE {} FROM PUBLIC, unsaid_web, unsaid_moderator').format(sql.Identifier(identity['database'])))
        database.execute(Path(__file__).with_name('schema.sql').read_text())


def moderator_connection():
    url = os.environ.get('MODERATOR_DATABASE_URL')
    if not url:
        raise click.ClickException('Set MODERATOR_DATABASE_URL in this private command environment.')
    return connection(url)


@click.group()
def cli():
    """Migrate and moderate Unsaid using separate private credentials."""


@cli.command('migrate')
def migrate():
    url = os.environ.get('MIGRATION_DATABASE_URL')
    if not url:
        raise click.ClickException('Set MIGRATION_DATABASE_URL.')
    migrate_database(url, os.environ.get('WEB_DATABASE_PASSWORD'), os.environ.get('MODERATOR_DATABASE_PASSWORD'))
    click.echo('Security schema and restricted roles are ready; existing posts preserved.')


@cli.command('list-posts')
@click.option('--before', type=click.IntRange(min=1))
@click.option('--limit', default=20, type=click.IntRange(1, 100))
def list_posts(before, limit):
    with moderator_connection() as database:
        rows = database.execute('SELECT id, body, created_at FROM public.posts WHERE (%s::BIGINT IS NULL OR id < %s) ORDER BY id DESC LIMIT %s', (before, before, limit)).fetchall()
    click.echo(json.dumps(rows, default=str))


@cli.command('list-reports')
@click.option('--limit', default=20, type=click.IntRange(1, 100))
def list_reports(limit):
    """List the oldest pending reports."""
    with moderator_connection() as database:
        rows = database.execute(
            'SELECT r.post_id, r.reason, r.created_at, p.body FROM unsaid_private.reports r '
            'JOIN public.posts p ON p.id=r.post_id WHERE r.reviewed_at IS NULL '
            'ORDER BY r.created_at, r.post_id, r.reason LIMIT %s', (limit,),
        ).fetchall()
    click.echo(json.dumps(rows, default=str))


@cli.command('dismiss-report')
@click.argument('post_id', type=click.IntRange(1, 2**63 - 1))
@click.argument('reason')
def dismiss_report(post_id, reason):
    """Clear a report from the queue while keeping the post public."""
    with moderator_connection() as database:
        reviewed = database.execute(
            'UPDATE unsaid_private.reports SET reviewed_at=CURRENT_TIMESTAMP '
            'WHERE post_id=%s AND reason=%s AND reviewed_at IS NULL', (post_id, reason),
        ).rowcount
    if not reviewed:
        raise click.ClickException('Pending report not found.')
    click.echo(f'Dismissed {reason} report for post {post_id}.')


@cli.command('delete-post')
@click.argument('post_id', type=click.IntRange(min=1))
@click.option('--reason', required=True)
@click.option('--operator', required=True)
def delete_post(post_id, reason, operator):
    if not 1 <= len(reason.strip()) <= 500 or not 1 <= len(operator.strip()) <= 100:
        raise click.ClickException('Reason must be 1–500 characters; operator must be 1–100.')
    with moderator_connection() as database:
        removed = database.execute('SELECT unsaid_private.remove_post(%s,%s,%s) AS removed', (post_id, operator.strip(), reason.strip())).fetchone()['removed']
    if not removed:
        raise click.ClickException('Post not found.')
    click.echo(f'Removed post {post_id}; moderation event recorded.')


@cli.command('prune-security')
def prune_security():
    with moderator_connection() as database:
        database.execute('SELECT unsaid_private.prune_security()')
    click.echo('Expired limiter, metrics, and moderation records removed.')


@cli.command('security-status')
def security_status():
    with moderator_connection() as database:
        capacity = database.execute('SELECT post_count, body_bytes, max_posts, max_bytes FROM unsaid_private.capacity WHERE singleton').fetchone()
        metrics = database.execute("SELECT coalesce(sum(requests),0) AS requests, coalesce(sum(requests) FILTER (WHERE status >= 500),0) AS failures, coalesce(sum(requests) FILTER (WHERE status=429),0) AS rate_limited, coalesce(sum(elapsed_ms)/nullif(sum(requests),0),0) AS mean_ms, coalesce(max(max_ms),0) AS max_ms FROM unsaid_private.metrics WHERE minute >= date_trunc('minute', clock_timestamp())-INTERVAL '4 minutes'").fetchone()
        disk = database.execute('SELECT pg_database_size(current_database()) AS bytes').fetchone()['bytes']
    utilization = max(capacity['post_count']/capacity['max_posts'], capacity['body_bytes']/capacity['max_bytes'])
    warnings = []
    if utilization >= .8:
        warnings.append('capacity_critical' if utilization >= .95 else 'capacity_warning')
    if metrics['requests'] >= 100 and metrics['failures']/metrics['requests'] >= .05:
        warnings.append('error_rate_warning')
    click.echo(json.dumps({'capacity': capacity, 'database_bytes': disk, 'last_five_minutes': metrics, 'alerts': warnings}, default=float))
    if warnings:
        raise click.exceptions.Exit(2)


@cli.command('analytics')
def analytics():
    """Show anonymous page views for the last 30 days."""
    with moderator_connection() as database:
        daily = database.execute(
            'SELECT day, page, views FROM unsaid_private.page_views '
            'WHERE day >= CURRENT_DATE - 29 ORDER BY day DESC, page'
        ).fetchall()
    totals = {}
    for row in daily:
        totals[row['page']] = totals.get(row['page'], 0) + row['views']
    click.echo(json.dumps({
        'window_days': 30,
        'total_page_views': sum(totals.values()),
        'views_by_page': totals,
        'daily_page_views': daily,
    }, default=str))


def main():
    try:
        cli()
    except (psycopg.Error, ValueError) as error:
        raise click.ClickException(f'Private operation failed ({type(error).__name__}); check permissions and configuration.') from None


if __name__ == '__main__':
    main()
