CREATE TABLE IF NOT EXISTS public.posts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE SCHEMA IF NOT EXISTS unsaid_private;
REVOKE ALL ON SCHEMA unsaid_private FROM PUBLIC;
CREATE TABLE IF NOT EXISTS unsaid_private.capacity (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    post_count BIGINT NOT NULL CHECK (post_count >= 0),
    body_bytes BIGINT NOT NULL CHECK (body_bytes >= 0),
    max_posts BIGINT NOT NULL DEFAULT 100000 CHECK (max_posts > 0),
    max_bytes BIGINT NOT NULL DEFAULT 104857600 CHECK (max_bytes > 0),
    max_clients INTEGER NOT NULL DEFAULT 100000 CHECK (max_clients > 0),
    successes TIMESTAMPTZ[] NOT NULL DEFAULT '{}'
);
INSERT INTO unsaid_private.capacity(singleton, post_count, body_bytes)
SELECT TRUE, count(*), coalesce(sum(octet_length(body)), 0) FROM public.posts
ON CONFLICT(singleton) DO UPDATE SET post_count=EXCLUDED.post_count, body_bytes=EXCLUDED.body_bytes;
CREATE TABLE IF NOT EXISTS unsaid_private.clients (
    client_hash TEXT PRIMARY KEY CHECK (client_hash ~ '^[a-f0-9]{64}$'),
    attempts TIMESTAMPTZ[] NOT NULL,
    touched_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS clients_expiry ON unsaid_private.clients(touched_at);
CREATE TABLE IF NOT EXISTS unsaid_private.moderation (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id BIGINT NOT NULL,
    operator TEXT NOT NULL CHECK (char_length(operator) BETWEEN 1 AND 100),
    reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS unsaid_private.reports (
    post_id BIGINT NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'personal_information')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TIMESTAMPTZ,
    PRIMARY KEY(post_id, reason)
);
CREATE INDEX IF NOT EXISTS reports_pending ON unsaid_private.reports(created_at, post_id, reason)
WHERE reviewed_at IS NULL;
CREATE TABLE IF NOT EXISTS unsaid_private.metrics (
    minute TIMESTAMPTZ NOT NULL,
    status INTEGER NOT NULL,
    requests BIGINT NOT NULL,
    elapsed_ms DOUBLE PRECISION NOT NULL,
    max_ms DOUBLE PRECISION NOT NULL,
    PRIMARY KEY(minute, status)
);
CREATE TABLE IF NOT EXISTS unsaid_private.page_views (
    day DATE NOT NULL,
    page TEXT NOT NULL CHECK (page IN ('home', 'feed', 'terms', 'privacy', 'not_found')),
    views BIGINT NOT NULL CHECK (views > 0),
    PRIMARY KEY(day, page)
);
CREATE TABLE IF NOT EXISTS unsaid_private.summary_clients (
    client_hash TEXT PRIMARY KEY CHECK (client_hash ~ '^[a-f0-9]{64}$'),
    requested_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS unsaid_private.summary_budget (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    requests TIMESTAMPTZ[] NOT NULL DEFAULT '{}'
);
INSERT INTO unsaid_private.summary_budget(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION unsaid_private.allow_summary(p_hash TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
DECLARE
    now_at TIMESTAMPTZ := clock_timestamp();
    recent TIMESTAMPTZ[];
BEGIN
    IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' THEN RETURN FALSE; END IF;
    SELECT ARRAY(SELECT t FROM unnest(requests) t WHERE t > now_at - INTERVAL '1 hour' ORDER BY t)
    INTO recent FROM unsaid_private.summary_budget WHERE singleton FOR UPDATE;
    IF cardinality(recent) >= 30 THEN RETURN FALSE; END IF;
    DELETE FROM unsaid_private.summary_clients WHERE requested_at <= now_at - INTERVAL '5 minutes';
    INSERT INTO unsaid_private.summary_clients(client_hash, requested_at) VALUES(p_hash, now_at)
    ON CONFLICT(client_hash) DO NOTHING;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    UPDATE unsaid_private.summary_budget SET requests=array_append(recent, now_at) WHERE singleton;
    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.submit_post(p_hash TEXT, p_body TEXT)
RETURNS TABLE(status INTEGER, retry_after INTEGER, id BIGINT, body TEXT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
DECLARE
    limits unsaid_private.capacity%ROWTYPE;
    attempts TIMESTAMPTZ[];
    recent TIMESTAMPTZ[];
    now_at TIMESTAMPTZ;
    wait_until TIMESTAMPTZ;
    post_row public.posts%ROWTYPE;
BEGIN
    IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_body IS NULL
       OR char_length(p_body) NOT BETWEEN 1 AND 1000 OR btrim(p_body) = '' THEN
        RETURN QUERY SELECT 400, 0, NULL::BIGINT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;
    SELECT * INTO STRICT limits FROM unsaid_private.capacity WHERE singleton FOR UPDATE;
    now_at := clock_timestamp();
    DELETE FROM unsaid_private.clients WHERE touched_at <= now_at - INTERVAL '1 hour';
    SELECT ARRAY(SELECT t FROM unnest(c.attempts) t WHERE t > now_at - INTERVAL '1 hour' ORDER BY t)
    INTO attempts FROM unsaid_private.clients c WHERE client_hash=p_hash;
    IF attempts IS NULL THEN
        IF (SELECT count(*) FROM unsaid_private.clients) >= limits.max_clients THEN
            RETURN QUERY SELECT 503, 60, NULL::BIGINT, NULL::TEXT, NULL::TIMESTAMPTZ;
            RETURN;
        END IF;
        attempts := ARRAY[]::TIMESTAMPTZ[];
    END IF;
    recent := ARRAY(SELECT t FROM unnest(attempts) t WHERE t > now_at - INTERVAL '1 minute' ORDER BY t);
    IF cardinality(recent) >= 5 THEN wait_until := recent[cardinality(recent)-4] + INTERVAL '1 minute'; END IF;
    IF cardinality(attempts) >= 30 THEN wait_until := greatest(wait_until, attempts[cardinality(attempts)-29] + INTERVAL '1 hour'); END IF;
    IF wait_until IS NOT NULL THEN
        RETURN QUERY SELECT 429, greatest(1, ceil(extract(epoch FROM wait_until-now_at))::INTEGER), NULL::BIGINT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;
    INSERT INTO unsaid_private.clients VALUES(p_hash, array_append(attempts, now_at), now_at)
    ON CONFLICT(client_hash) DO UPDATE SET attempts=EXCLUDED.attempts, touched_at=EXCLUDED.touched_at;
    recent := ARRAY(SELECT t FROM unnest(limits.successes) t WHERE t > now_at - INTERVAL '1 minute' ORDER BY t);
    IF cardinality(recent) >= 100 THEN
        RETURN QUERY SELECT 429, greatest(1, ceil(extract(epoch FROM recent[1]+INTERVAL '1 minute'-now_at))::INTEGER), NULL::BIGINT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;
    IF limits.post_count >= limits.max_posts OR limits.body_bytes + octet_length(p_body) > limits.max_bytes THEN
        RETURN QUERY SELECT 503, 60, NULL::BIGINT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;
    INSERT INTO public.posts(body) VALUES(p_body) RETURNING * INTO post_row;
    UPDATE unsaid_private.capacity SET post_count=post_count+1, body_bytes=body_bytes+octet_length(p_body),
        successes=array_append(recent, now_at) WHERE singleton;
    RETURN QUERY SELECT 201, 0, post_row.id, post_row.body, post_row.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.submit_report(p_id BIGINT, p_reason TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.posts WHERE id=p_id FOR KEY SHARE;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    INSERT INTO unsaid_private.reports(post_id, reason) VALUES(p_id, p_reason)
    ON CONFLICT(post_id, reason) DO NOTHING;
    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.remove_post(p_id BIGINT, p_operator TEXT, p_reason TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
DECLARE removed_bytes INTEGER;
BEGIN
    IF p_operator IS NULL OR char_length(btrim(p_operator)) NOT BETWEEN 1 AND 100
       OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN
        RAISE EXCEPTION 'Operator and reason are required' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM unsaid_private.capacity WHERE singleton FOR UPDATE;
    DELETE FROM public.posts WHERE id=p_id RETURNING octet_length(body) INTO removed_bytes;
    IF removed_bytes IS NULL THEN RETURN FALSE; END IF;
    UPDATE unsaid_private.capacity SET post_count=post_count-1, body_bytes=body_bytes-removed_bytes WHERE singleton;
    INSERT INTO unsaid_private.moderation(post_id, operator, reason) VALUES(p_id, p_operator, p_reason);
    DELETE FROM unsaid_private.moderation WHERE created_at < clock_timestamp()-INTERVAL '90 days';
    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.record_metric(p_status INTEGER, p_elapsed DOUBLE PRECISION)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
BEGIN
    IF p_status NOT BETWEEN 100 AND 599 OR p_elapsed < 0 OR p_elapsed > 600000 THEN RETURN; END IF;
    INSERT INTO unsaid_private.metrics VALUES(date_trunc('minute', clock_timestamp()), p_status, 1, p_elapsed, p_elapsed)
    ON CONFLICT(minute,status) DO UPDATE SET requests=metrics.requests+1,
        elapsed_ms=metrics.elapsed_ms+EXCLUDED.elapsed_ms, max_ms=greatest(metrics.max_ms, EXCLUDED.max_ms);
    DELETE FROM unsaid_private.metrics WHERE minute < clock_timestamp()-INTERVAL '1 day';
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.record_page_view(p_page TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
BEGIN
    IF p_page NOT IN ('home', 'feed', 'terms', 'privacy', 'not_found') THEN RETURN; END IF;
    INSERT INTO unsaid_private.page_views VALUES(CURRENT_DATE, p_page, 1)
    ON CONFLICT(day, page) DO UPDATE SET views=page_views.views+1;
    DELETE FROM unsaid_private.page_views WHERE day < CURRENT_DATE - 29;
END;
$$;

CREATE OR REPLACE FUNCTION unsaid_private.prune_security()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, unsaid_private, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM unsaid_private.capacity WHERE singleton FOR UPDATE;
    DELETE FROM unsaid_private.clients WHERE touched_at <= clock_timestamp()-INTERVAL '1 hour';
    DELETE FROM unsaid_private.summary_clients WHERE requested_at <= clock_timestamp()-INTERVAL '5 minutes';
    UPDATE unsaid_private.summary_budget SET requests=ARRAY(
        SELECT t FROM unnest(requests) t WHERE t > clock_timestamp()-INTERVAL '1 hour' ORDER BY t
    ) WHERE singleton;
    DELETE FROM unsaid_private.moderation WHERE created_at < clock_timestamp()-INTERVAL '90 days';
    DELETE FROM unsaid_private.metrics WHERE minute < clock_timestamp()-INTERVAL '1 day';
    DELETE FROM unsaid_private.page_views WHERE day < CURRENT_DATE - 29;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA unsaid_private FROM PUBLIC, unsaid_web, unsaid_moderator;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA unsaid_private FROM PUBLIC, unsaid_web, unsaid_moderator;
GRANT EXECUTE ON FUNCTION unsaid_private.allow_summary(TEXT) TO unsaid_web;
REVOKE ALL ON public.posts FROM PUBLIC, unsaid_web, unsaid_moderator;
REVOKE ALL ON SEQUENCE public.posts_id_seq FROM PUBLIC, unsaid_web, unsaid_moderator;
GRANT USAGE ON SCHEMA public, unsaid_private TO unsaid_web, unsaid_moderator;
GRANT SELECT ON public.posts TO unsaid_web, unsaid_moderator;
GRANT EXECUTE ON FUNCTION unsaid_private.submit_post(TEXT,TEXT), unsaid_private.record_metric(INTEGER,DOUBLE PRECISION), unsaid_private.record_page_view(TEXT) TO unsaid_web;
GRANT EXECUTE ON FUNCTION unsaid_private.submit_report(BIGINT,TEXT) TO unsaid_web;
GRANT EXECUTE ON FUNCTION unsaid_private.remove_post(BIGINT,TEXT,TEXT), unsaid_private.prune_security() TO unsaid_moderator;
GRANT SELECT ON unsaid_private.capacity, unsaid_private.metrics, unsaid_private.moderation, unsaid_private.reports, unsaid_private.page_views TO unsaid_moderator;
GRANT UPDATE (reviewed_at) ON unsaid_private.reports TO unsaid_moderator;
