import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from '@playwright/test';

test('newsfeed search finds a public thought and can be cleared in a browser', async () => {
  const baseUrl = process.env.BROWSER_TEST_BASE_URL;
  assert.ok(baseUrl, 'BROWSER_TEST_BASE_URL must point to the disposable integration server');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const marker = `browser-${randomUUID()}`;
    const created = await page.request.post(`${baseUrl}/api/posts`, { data: { body: `${marker} quiet dawn` } });
    assert.equal(created.status(), 201);
    const unrelated = await page.request.post(`${baseUrl}/api/posts`, { data: { body: `${marker} bright afternoon` } });
    assert.equal(unrelated.status(), 201);

    await page.goto(`${baseUrl}/feed`);
    await page.getByRole('heading', { name: 'Latest thoughts' }).waitFor();
    const query = `${marker} quiet`;
    await page.getByRole('searchbox', { name: 'Search the newsfeed' }).fill(query);
    await page.getByRole('button', { name: 'Search' }).click();
    await page.waitForFunction(({ expectedBody, excludedBody }) => {
      const feed = document.querySelector('.feed');
      if (!feed || feed.getAttribute('aria-busy') !== 'false') return false;
      const bodies = [...feed.querySelectorAll('.post-body')].map(post => post.textContent || '');
      return bodies.some(body => body.includes(expectedBody)) && !bodies.some(body => body.includes(excludedBody));
    }, { expectedBody: `${marker} quiet dawn`, excludedBody: `${marker} bright afternoon` });

    assert.equal(await page.getByRole('article').count(), 1);
    assert.equal(new URL(page.url()).searchParams.get('q'), query);
    assert.equal(await page.getByText(`${marker} bright afternoon`).count(), 0);

    await page.getByRole('searchbox', { name: 'Search the newsfeed' }).fill(`${marker} absent`);
    await page.getByRole('button', { name: 'Search' }).click();
    await page.waitForFunction(() => document.querySelector('.feed')?.getAttribute('aria-busy') === 'false'
      && document.body.textContent.includes('No matching thoughts yet.'));
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.waitForFunction(() => document.querySelector('.feed')?.getAttribute('aria-busy') === 'false'
      && document.querySelector('.newsfeed-results h2')?.textContent.includes('Latest thoughts'));
    assert.equal(new URL(page.url()).searchParams.has('q'), false);
  } finally {
    await browser.close();
  }
});

test('public posting links to the published thought and readers can report it', async () => {
  const baseUrl = process.env.BROWSER_TEST_BASE_URL;
  assert.ok(baseUrl, 'BROWSER_TEST_BASE_URL must point to the disposable integration server');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8_000);
    const body = `Synthetic public thought ${randomUUID()}`;
    await page.goto(baseUrl);

    const textarea = page.getByRole('textbox', { name: 'Your anonymous post' });
    assert.equal(await textarea.getAttribute('placeholder'), 'What’s a small thing that stayed with you today?');
    assert.equal(await textarea.inputValue(), '');
    assert.match(await page.locator('#post-help').innerText(), /public and searchable/i);
    const browse = page.getByRole('link', { name: 'Browse thoughts' });
    assert.equal(await browse.getAttribute('href'), '/feed');

    await textarea.fill(body);
    const published = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/posts' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Share a thought' }).click();
    const response = await published;
    assert.equal(response.status(), 201);
    const post = await response.json();
    await page.getByRole('link', { name: 'View your thought' }).click();
    await page.waitForURL(`**/#post-${post.id}`);
    await page.locator(`#post-${post.id}`).getByText(body, { exact: true }).waitFor();

    await page.locator('.feed[aria-busy="false"]').waitFor();
    const moreRecent = { ...post, id: (BigInt(post.id) + 20n).toString(), body: 'Synthetic newer thought' };
    await page.route('**/api/posts', route => route.fulfill({
      json: { posts: [moreRecent], next_cursor: moreRecent.id },
    }), { times: 1 });
    await page.getByRole('button', { name: 'Newest first' }).click();
    await page.getByText(moreRecent.body, { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'View your thought' }).getAttribute('href'), `#post-${post.id}`);
    await page.locator(`#post-${post.id}`).getByText(body, { exact: true }).waitFor();

    await browse.click();
    await page.waitForURL('**/feed');
    const card = page.getByRole('article').filter({ hasText: body });
    await card.getByText('Report', { exact: true }).click();
    await card.getByLabel('Reason', { exact: true }).selectOption('spam');
    await card.getByRole('button', { name: 'Send report' }).click();
    await card.getByText('Report received.', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});
