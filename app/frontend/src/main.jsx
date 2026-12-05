import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './newsfeed.css';

const MAX_LENGTH = 1000;
const COOKIE_NOTICE_KEY = 'unsaid-cookie-notice-dismissed';

async function api(path, options) {
  const response = await fetch(path, options);
  let data;
  try { data = await response.json(); } catch { throw new Error('We couldn’t reach the server. Please try again.'); }
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

let startupPostsRequest = null;
if (['/', '/feed'].includes(window.location.pathname)) {
  const query = new URLSearchParams(window.location.search).get('q');
  const path = `/api/posts${query ? `?${new URLSearchParams({ q: query })}` : ''}`;
  startupPostsRequest = { path, promise: api(path) };
}

const postDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

function PostCard({ post }) {
  const [reporting, setReporting] = useState(false);
  const [reportSent, setReportSent] = useState(false);
  const [reportError, setReportError] = useState('');
  const tone = Number(post.id) % 4;
  const postedAt = new Date(post.created_at);

  async function reportPost(event) {
    event.preventDefault();
    if (reporting || reportSent) return;
    const reason = new FormData(event.currentTarget).get('reason');
    setReporting(true);
    setReportError('');
    try {
      await api(`/api/posts/${post.id}/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      setReportSent(true);
    } catch (error) {
      setReportError(error.message);
    } finally {
      setReporting(false);
    }
  }

  return <article id={`post-${post.id}`} className="post-card" tabIndex={-1}>
    <div className="post-meta">
      <span className={`post-avatar tone-${tone}`} aria-hidden="true">{['✳', '◒', '✺', '◈'][tone]}</span>
      <span>Someone, somewhere</span>
      <time dateTime={post.created_at} title={postedAt.toLocaleString()}>{postDateFormatter.format(postedAt)}</time>
    </div>
    <p className="post-body">{post.body}</p>
    <details className="post-report">
      <summary className="post-foot" aria-label="Report">
        <span className="post-number">THOUGHT {String(post.id).padStart(3, '0')}</span>
        <span className="report-action">Report</span>
      </summary>
      {!reportSent && <form onSubmit={reportPost}>
        <label htmlFor={`reason-${post.id}`}>Reason</label>
        <select id={`reason-${post.id}`} name="reason" defaultValue="" required disabled={reporting}>
          <option value="" disabled>Choose a reason</option>
          <option value="spam">Spam</option>
          <option value="harassment">Harassment</option>
          <option value="personal_information">Personal information</option>
        </select>
        <button className="outline-button" disabled={reporting}>{reporting ? 'Sending…' : 'Send report'}</button>
      </form>}
      {reportError && <p role="alert" className="error-message">{reportError}</p>}
      <p role="status" className={reportSent ? 'success-message' : 'sr-only'}>{reportSent ? 'Report received.' : ''}</p>
    </details>
  </article>;
}

function FeedFooter() {
  return (
    <footer className="feed-footer">
      <span aria-hidden="true">✳</span> Different lives. Familiar feelings.
      <a href="/terms">Terms of Use</a>
      <a href="/privacy">Privacy Policy</a>
    </footer>
  );
}

function NotFound() {
  return <main className="not-found-page policy-page">
    <span className="eyebrow">404 · PAGE NOT FOUND</span>
    <h1>This page has gone <em>quiet.</em></h1>
    <p>We couldn’t find the page you were looking for.</p>
    <div className="not-found-actions">
      <a className="post-button" href="/">Back to Unsaid <Arrow /></a>
      <a className="outline-button" href="/feed">Browse thoughts <Arrow /></a>
    </div>
  </main>;
}

function CookieNotice() {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(COOKIE_NOTICE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  if (dismissed) return null;

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(COOKIE_NOTICE_KEY, 'true');
    } catch {
      // Dismissal still works for this page when browser storage is unavailable.
    }
  }

  return (
    <aside className="cookie-notice" aria-label="Cookie notice">
      <p>Unsaid uses no cookies or third-party analytics. <a href="/privacy">Privacy Policy</a></p>
      <button className="outline-button" type="button" onClick={dismiss} aria-label="Dismiss cookie notice">
        Dismiss
      </button>
    </aside>
  );
}

function TermsOfUse() {
  return (
    <>
      <p>These terms apply when you browse, post, or report content on Unsaid.</p>

      <h2>Public posts</h2>
      <p>
        Anyone can read and search your posts. Each post shows its text, post number,
        and time without an author name. Leave out names, contact details, and anything
        else that could identify you or someone else. You can’t edit or delete your
        own post after publishing it.
      </p>

      <h2>What you can share</h2>
      <p>
        Share only text you wrote or have permission to post. By publishing it, you
        give Unsaid permission to store and display that post on the site.
      </p>
      <p>
        Don’t post spam, threats, harassment, private information, or unlawful content.
        Respect posting limits and use reports in good faith.
      </p>

      <h2>Reports and moderation</h2>
      <p>
        Use Report on a post to flag spam, harassment, or personal information
        privately. Reports record the post number, the reason you select, and
        timestamps. Moderators may remove posts that break these rules. Unsaid may
        temporarily pause posting and reporting.
      </p>

      <h2>AI summaries</h2>
      <p>
        If the optional summary feature is enabled, requesting a summary sends up
        to ten recent public posts to OpenAI. See the <a href="/privacy">Privacy
        Policy</a> before using it.
      </p>

      <h2>Privacy</h2>
      <p>
        Read the <a href="/privacy">Privacy Policy</a> for how Unsaid handles
        posts, reports, and connection data.
      </p>
    </>
  );
}

function PrivacyPolicy() {
  return (
    <>
      <p>Unsaid lets you share and read thoughts without an account or profile.</p>

      <h2>Public posts and search</h2>
      <p>
        Anyone can read and search the text you post, along with its post number and
        publication time. Posts have no author field. Leave out names, contact details,
        and anything else that could identify you or someone else. Search terms appear
        in the feed’s URL and may remain in your browser history or in access logs.
      </p>

      <h2>Connection data</h2>
      <p>
        Unsaid checks your IP address when you post, submit a report, or request an
        AI summary. To limit abuse, it saves a coded version of your IP address and
        the times of posting attempts in a separate record. Posting records expire
        after an hour. The separate summary limit record is used for five minutes,
        then cleared by the next summary request or a maintenance task.
      </p>

      <h2>Reports and moderation</h2>
      <p>
        Reports are visible to moderators and contain the post number, selected
        reason, submission time, and review time if reviewed. Repeated reports for
        the same post and reason are grouped. The report record contains no reporter identity.
      </p>
      <p>
        You can’t edit or delete your own posts. To flag identifying details, use
        Report on the post and choose Personal information. When a moderator removes
        a post, its reports are removed too. A private record keeps the post number,
        moderator identifier, removal reason, and time. Moderation and maintenance
        cleanup removes records older than 90 days.
      </p>

      <h2>Optional AI summaries</h2>
      <p>
        If enabled, you can request a summary of up to ten of the newest public
        posts. Unsaid sends those post texts to OpenAI’s API; your browser IP is
        not included in the prompt, though OpenAI receives the request from Unsaid’s
        server. OpenAI generally retains API content in abuse monitoring logs for
        up to 30 days, with longer retention possible for legal or safety reasons.
        The app requests that the response not be stored; the summary is not stored
        by Unsaid. You can browse without using it. See <a href="https://developers.openai.com/api/docs/guides/your-data" target="_blank" rel="noreferrer">OpenAI’s API data controls</a>.
      </p>

      <h2>Cookies and browser storage</h2>
      <p>
        Unsaid uses no cookies or third-party analytics. If you dismiss the cookie
        notice, Unsaid remembers that choice in this browser.
      </p>

      <h2>Analytics, service metrics, logs, and backups</h2>
      <p>
        Unsaid counts daily views of the Home, Feed, Terms, Privacy, and not-found
        pages for up to 30 days. These totals include no visitor identifiers, IP
        addresses, or search terms. Unsaid also groups request counts, response codes,
        and response times to monitor service health; those metrics are removed after
        a day. The site’s host or your network may keep separate access logs,
        including IP addresses. Backups may retain removed data until those backups expire.
      </p>
      <p>For posting rules, read the <a href="/terms">Terms of Use</a>.</p>
    </>
  );
}

const policyPages = {
  '/terms': { title: 'Terms of Use', Content: TermsOfUse },
  '/privacy': { title: 'Privacy Policy', Content: PrivacyPolicy },
};

function App() {
  const pathname = window.location.pathname;
  const newsfeed = pathname === '/feed';
  const policy = policyPages[pathname];
  const notFound = pathname !== '/' && !newsfeed && !policy;
  const [posts, setPosts] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [feedError, setFeedError] = useState('');
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryText, setSummaryText] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const [retryBefore, setRetryBefore] = useState(null);
  const [retryQuery, setRetryQuery] = useState('');
  const [body, setBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState('');
  const [sharedPost, setSharedPost] = useState(null);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const [searchTerm, setSearchTerm] = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const textarea = useRef(null);
  const honeypot = useRef(null);
  const dialog = useRef(null);
  const requestId = useRef(0);
  const length = Array.from(body.trim()).length;
  const sharedPostInFeed = sharedPost && posts.some(post => post.id === sharedPost.id);
  const sharedPostOutsidePage = sharedPost && !sharedPostInFeed && cursor
    && BigInt(sharedPost.id) < BigInt(cursor);

  async function loadPosts(before = null, query = searchTerm) {
    const id = ++requestId.current;
    setLoading(true);
    setFeedError('');
    setRetryBefore(before);
    setRetryQuery(query);
    try {
      const params = new URLSearchParams();
      if (before) params.set('before', before);
      if (query) params.set('q', query);
      const path = `/api/posts${params.size ? `?${params}` : ''}`;
      const request = startupPostsRequest && !before && path === startupPostsRequest.path
        ? startupPostsRequest.promise
        : api(path);
      if (startupPostsRequest?.path === path) startupPostsRequest = null;
      const data = await request;
      if (id !== requestId.current) return;
      setPosts(current => before ? [...current, ...data.posts.filter(post => !current.some(existing => existing.id === post.id))] : data.posts);
      setCursor(data.next_cursor);
    } catch (error) {
      if (id === requestId.current) setFeedError(error.message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (notFound) {
      document.title = 'Page Not Found | Unsaid';
      return;
    }
    if (policy) {
      document.title = `${policy.title} | Unsaid`;
      return;
    }
    loadPosts(null, searchTerm);
  }, []);
  useEffect(() => {
    if (newsfeed) api('/api/summary').then(data => setSummaryEnabled(data.enabled)).catch(() => {});
  }, [newsfeed]);
  useEffect(() => {
    if (!newsfeed) return;
    function syncSearchFromUrl() {
      const query = new URLSearchParams(window.location.search).get('q') || '';
      setSearchDraft(query);
      setSearchTerm(query);
      loadPosts(null, query);
    }
    window.addEventListener('popstate', syncSearchFromUrl);
    return () => window.removeEventListener('popstate', syncSearchFromUrl);
  }, [newsfeed]);
  useEffect(() => {
    if (privacyOpen) dialog.current.showModal();
    else dialog.current.close();
  }, [privacyOpen]);

  async function submit(event) {
    event.preventDefault();
    if (posting || !body.trim() || length > MAX_LENGTH) return;
    setPosting(true);
    setPostError('');
    setSharedPost(null);
    try {
      const post = await api('/api/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body, website: honeypot.current?.value || '' }) });
      ++requestId.current;
      setLoading(false);
      setFeedError('');
      setPosts(current => [post, ...current.filter(existing => existing.id !== post.id)]);
      setBody('');
      setSharedPost(post);
      await loadPosts(null, '');
    } catch (error) { setPostError(error.message); }
    finally { setPosting(false); }
  }

  function startWriting() {
    if (!textarea.current) {
      window.location.assign('/#thought');
      return;
    }
    textarea.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    textarea.current.focus({ preventScroll: true });
  }

  function searchPosts(event) {
    event.preventDefault();
    const query = searchDraft.trim();
    setSearchTerm(query);
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    window.history.pushState({}, '', `/feed${params.size ? `?${params}` : ''}`);
    loadPosts(null, query);
  }

  async function summarizePosts() {
    if (summaryLoading) return;
    setSummaryLoading(true);
    setSummaryError('');
    setSummaryText('');
    try {
      const result = await api('/api/summary', { method: 'POST' });
      setSummaryText(result.summary);
    } catch (error) {
      setSummaryError(error.message);
    } finally {
      setSummaryLoading(false);
    }
  }

  return <>
    <header className="header">
      <a className="wordmark" href="/" aria-label="Unsaid home"><span className="brand-mark" aria-hidden="true">u.</span>unsaid</a>
      <nav aria-label="Main navigation">
        {newsfeed ? <a className="text-button" href="/">Home</a> : <a className="text-button" href="/feed">Browse thoughts</a>}
        <button className="nav-write" onClick={startWriting}>Let it out <Arrow /></button>
        <button className="text-button privacy-link" onClick={() => setPrivacyOpen(true)}>A note on privacy</button>
      </nav>
    </header>
    {!policy && !notFound && <CookieNotice />}
    {notFound ? <NotFound /> : policy ? <main className="policy-page">
      <h1>{policy.title}</h1>
      <policy.Content />
    </main> : newsfeed ? <main className="newsfeed-page">
      <section className="newsfeed-intro">
        <span className="eyebrow"><span className="small-star" aria-hidden="true">✳</span> A SHARED SPACE. NO NAMES.</span>
        <h1>The things<br />we <em>carry.</em></h1>
        <p>Small thoughts, honest moments, and reminders that none of us are alone.</p>
        <form className="search-form" role="search" onSubmit={searchPosts}>
          <label className="sr-only" htmlFor="post-search">Search the newsfeed</label>
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input id="post-search" type="search" maxLength="100" placeholder="Search thoughts…" value={searchDraft} onChange={event => setSearchDraft(event.target.value)} />
          <button className="search-button" type="submit">Search</button>
        </form>
        <p className="search-hint">Search public thoughts by keyword. Results stay anonymous.</p>
      </section>
      {summaryEnabled && <section className="ai-summary" aria-labelledby="summary-title">
        <div>
          <h2 id="summary-title">A little perspective</h2>
          <p>On request, up to ten recent public posts are sent to OpenAI to make a short theme summary. OpenAI generally retains API content for up to 30 days, with limited legal or safety exceptions. <a href="/privacy">Privacy details</a></p>
        </div>
        <button className="outline-button" onClick={summarizePosts} disabled={summaryLoading}>
          {summaryLoading ? 'Finding themes…' : 'Summarize recent thoughts'} <Arrow />
        </button>
        {summaryText && <p className="ai-summary-result" role="status">{summaryText}</p>}
        {summaryError && <p className="error-message" role="alert">{summaryError}</p>}
      </section>}
      <section className="newsfeed-results" aria-label="Community newsfeed">
        <div className="feed-heading"><h2>{searchTerm ? `Thoughts about “${searchTerm}”` : 'Latest thoughts'} <span aria-hidden="true">↘</span></h2><button className="refresh-button" onClick={() => loadPosts(null, searchTerm)} disabled={loading}>Newest first <span aria-hidden="true">↻</span></button></div>
        <div className="feed" aria-busy={loading}>
          {posts.map(post => <PostCard key={post.id} post={post} />)}
          {loading && <div className="loading-state" role="status"><span className="loading-dot" /> Gathering thoughts…</div>}
          {feedError && <div className="feed-state" role="alert"><h3>A moment of quiet.</h3><p>{feedError}</p><button className="outline-button" onClick={() => loadPosts(retryBefore, retryQuery)}>Try again <Arrow /></button></div>}
          {!loading && !feedError && posts.length === 0 && <div className="feed-state empty-state"><span className="empty-symbol" aria-hidden="true">✳</span><h3>{searchTerm ? 'No matching thoughts yet.' : <>Every conversation starts<br />with one thought.</>}</h3><p>{searchTerm ? 'Try another word, or clear your search to browse everything.' : 'This space is yours. Be the first to leave something here.'}</p>{searchTerm ? <button className="outline-button" onClick={() => { setSearchDraft(''); setSearchTerm(''); window.history.pushState({}, '', '/feed'); loadPosts(null, ''); }}>Clear search</button> : <a className="outline-button" href="/#thought">Write the first thought <Arrow /></a>}</div>}
          {cursor && !loading && !feedError && <button className="load-more" onClick={() => loadPosts(cursor, searchTerm)}>A few more thoughts <span aria-hidden="true">↓</span></button>}
        </div>
        <FeedFooter />
      </section>
    </main> : <main className="layout">
      <aside className="intro">
        <div className="eyebrow"><span className="small-star">✳</span> A SHARED SPACE. NO NAMES.</div>
        <h1>Some things<br />are easier<br />left <em>unsaid.</em></h1>
        <p className="intro-copy">But they don’t have to stay that way.<br />A little corner of the internet for whatever’s on your mind.</p>
        <div className="line-art" aria-hidden="true"><svg viewBox="0 0 260 160" fill="none"><path d="M22 135C85 153 58 29 110 31C163 33 89 153 150 132C211 111 138 13 187 24C219 31 207 93 240 75" stroke="currentColor" strokeWidth="2"/><path d="m226 73 16 1-6 15" stroke="currentColor" strokeWidth="2"/></svg></div>
        <div className="space-note"><span aria-hidden="true">◌</span><p>No profiles. No followers.<br />Just a little more human.</p></div>
        <div className="side-footer">A place to be yourself.<br />Even without your name.</div>
      </aside>

      <section className="feed-column" aria-label="Anonymous community">
        <form className="composer" onSubmit={submit}>
          <div className="sr-only" aria-hidden="true">
            <label htmlFor="website">Leave this field empty</label>
            <input ref={honeypot} id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <div className="composer-heading"><span className="anonymous-avatar" aria-hidden="true">✳</span><div><strong>You, anonymously</strong><span>A thought, a confession, a small win.</span></div><span className="private-tag"><span aria-hidden="true">◈</span> NO NAME NEEDED</span></div>
          <label className="sr-only" htmlFor="thought">Your anonymous post</label>
          <textarea ref={textarea} id="thought" placeholder="What’s a small thing that stayed with you today?" value={body} onChange={event => { setBody(event.target.value); setSharedPost(null); }} disabled={posting} aria-describedby="post-help post-count" />
          <p id="post-help" className="composer-help">Your post will be public and searchable. Your name won’t appear. Leave out identifying details.</p>
          <div className="composer-bottom"><span id="post-count" className={length > MAX_LENGTH ? 'over-limit' : ''}>{length.toLocaleString()} <span>/ 1,000</span></span><button className="post-button" disabled={posting || !body.trim() || length > MAX_LENGTH}>{posting ? 'Sharing…' : 'Share a thought'} <Arrow /></button></div>
          {postError && <p role="alert" className="error-message">{postError} Your draft is still here.</p>}
          <p role="status" className={sharedPost ? 'success-message' : 'sr-only'}>
            {sharedPost && <>
              Your thought is out there.{' '}
              {(sharedPostInFeed || sharedPostOutsidePage) && <a href={`#post-${sharedPost.id}`}>View your thought</a>}
            </>}
          </p>
        </form>
        {sharedPostOutsidePage && <PostCard post={sharedPost} />}
        <div className="feed-heading"><h2>The things we carry <span aria-hidden="true">↘</span></h2><button className="refresh-button" onClick={() => loadPosts(null, '')} disabled={loading}>Newest first <span aria-hidden="true">↻</span></button></div>
        <div className="feed" aria-busy={loading}>
          {posts.map(post => <PostCard key={post.id} post={post} />)}
          {loading && <div className="loading-state" role="status"><span className="loading-dot" /> Gathering thoughts…</div>}
          {feedError && <div className="feed-state" role="alert"><h3>A moment of quiet.</h3><p>{feedError}</p><button className="outline-button" onClick={() => loadPosts(retryBefore)}>Try again <Arrow /></button></div>}
          {!loading && !feedError && posts.length === 0 && <div className="feed-state empty-state"><span className="empty-symbol" aria-hidden="true">✳</span><h3>Every conversation starts<br />with one thought.</h3><p>This space is yours. Be the first to leave something here.</p><button className="outline-button" onClick={startWriting}>Write the first thought <Arrow /></button></div>}
          {cursor && !loading && !feedError && <button className="load-more" onClick={() => loadPosts(cursor)}>A few more thoughts <span aria-hidden="true">↓</span></button>}
        </div>
        <FeedFooter />
      </section>
    </main>}
    <dialog ref={dialog} onCancel={() => setPrivacyOpen(false)} onClick={event => { if (event.target === dialog.current) setPrivacyOpen(false); }} aria-labelledby="privacy-title">
      <div className="dialog-content">
        <button className="dialog-close" aria-label="Close privacy note" onClick={() => setPrivacyOpen(false)}>×</button>
        <span className="eyebrow">A NOTE ON PRIVACY</span>
        <h2 id="privacy-title">Your words.<br />Without your name.</h2>
        <p>Unsaid has no accounts, profiles, or public author identities. Posts contain only your text, a post number, and the time you shared it.</p>
        <p>Everything you post is public. Leave out names, contact details, and anything else that could identify you or someone else. Only moderators can remove posts.</p>
        <p>Your hosting provider or network may keep connection logs, including IP addresses. See the <a href="/privacy">Privacy Policy</a> for details.</p>
        <button className="post-button" onClick={() => setPrivacyOpen(false)}>Got it <Arrow /></button>
      </div>
    </dialog>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
