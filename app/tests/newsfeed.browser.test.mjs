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
