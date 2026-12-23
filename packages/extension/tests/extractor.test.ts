import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import {
  detectAccessRestriction,
  extractPageContent,
  extractPageLinks,
  extractPageTables,
} from '../src/extractor.js';

function createDoc(html: string, url = 'https://research.example.org/reports/q4'): Document {
  const { document } = parseHTML(html);
  Object.defineProperty(document, 'location', {
    value: { href: url },
    configurable: true,
  });
  Object.defineProperty(document, 'baseURI', {
    value: url,
    configurable: true,
  });
  return document as unknown as Document;
}

test('extractPageContent captures title, headings, metadata, readable text, and pagination', () => {
  const doc = createDoc(`
    <html lang="en">
      <head>
        <title>Grid Storage Report 2026</title>
        <meta name="description" content="Annual grid storage capacity figures." />
        <meta name="author" content="Research Desk" />
        <meta property="article:published_time" content="2026-11-01" />
        <meta name="keywords" content="grid, storage, batteries" />
        <link rel="canonical" href="https://research.example.org/reports/q4" />
      </head>
      <body>
        <nav><a href="/home">Home</a></nav>
        <main>
          <h1 id="top">Grid Storage Report 2026</h1>
          <p>Utility-scale deployments reached 140 GWh globally.</p>
          <h2 id="regional">Regional Breakdown</h2>
          <p>${'Detailed analysis paragraph. '.repeat(35)}</p>
          <input type="password" value="secret-should-never-appear" />
          <div style="display: none">Hidden secret text</div>
        </main>
        <script>window.__ignored = "secret";</script>
      </body>
    </html>
  `);

  const page = extractPageContent(doc, { tabId: 7, offset: 0, maxChars: 500 });
  assert.equal(page.title, 'Grid Storage Report 2026');
  assert.equal(page.url, 'https://research.example.org/reports/q4');
  assert.equal(page.metadata.author, 'Research Desk');
  assert.equal(page.metadata.language, 'en');
  assert.deepEqual(page.metadata.keywords, ['grid', 'storage', 'batteries']);
  assert.equal(page.headings.length, 2);
  assert.equal(page.headings[0].level, 1);
  assert.equal(page.headings[1].text, 'Regional Breakdown');
  assert.match(page.text, /140 GWh/);
  assert.doesNotMatch(page.text, /secret-should-never-appear/);
  assert.doesNotMatch(page.text, /Hidden secret text/);
  assert.equal(page.hasMore, true);
  assert.ok(page.nextOffset !== null && page.nextOffset > 0);

  const pageChunk2 = extractPageContent(doc, {
    tabId: 7,
    offset: page.nextOffset ?? 0,
    maxChars: 5000,
  });
  assert.equal(pageChunk2.hasMore, false);
  assert.equal(
    page.text.length + pageChunk2.text.length,
    page.totalTextLength
  );
});

test('extractPageTables preserves headers, rows, caption, nearby heading, and pagination', () => {
  const doc = createDoc(`
    <html>
      <body>
        <h2>Deployment Capacity</h2>
        <table>
          <caption>Annual Installations</caption>
          <thead>
            <tr><th>Region</th><th>2025 (GWh)</th><th>2026 (GWh)</th></tr>
          </thead>
          <tbody>
            <tr><td>North America</td><td>35</td><td>48</td></tr>
            <tr><td>Europe</td><td>22</td><td>31</td></tr>
            <tr><td>Asia-Pacific</td><td>51</td><td>61</td></tr>
          </tbody>
        </table>
      </body>
    </html>
  `);

  const result = extractPageTables(doc, { tabId: 3, rowOffset: 0, maxRows: 2 });
  assert.equal(result.totalTables, 1);
  assert.equal(result.tables[0].caption, 'Annual Installations');
  assert.equal(result.tables[0].nearbyHeading, 'Deployment Capacity');
  assert.deepEqual(result.tables[0].headers, ['Region', '2025 (GWh)', '2026 (GWh)']);
  assert.equal(result.tables[0].rows.length, 2);
  assert.equal(result.tables[0].totalRows, 3);
  assert.equal(result.tables[0].truncated, true);
});

test('extractPageLinks resolves relative links, filters javascript:, and classifies internal vs external', () => {
  const doc = createDoc(`
    <html>
      <body>
        <h2>References</h2>
        <a href="/appendix.pdf">Appendix PDF</a>
        <a href="https://partner.example.com/data">Partner Data</a>
        <a href="javascript:void(0)">Ignore JS</a>
        <a href="#top">Ignore Fragment</a>
      </body>
    </html>
  `);

  const all = extractPageLinks(doc, { tabId: 1 });
  assert.equal(all.totalLinks, 2);
  assert.equal(all.links[0].href, 'https://research.example.org/appendix.pdf');
  assert.equal(all.links[0].isExternal, false);
  assert.equal(all.links[0].sectionHeading, 'References');
  assert.equal(all.links[1].isExternal, true);

  const externalOnly = extractPageLinks(doc, { tabId: 1, externalOnly: true });
  assert.equal(externalOnly.totalLinks, 1);
  assert.equal(externalOnly.links[0].href, 'https://partner.example.com/data');
});

test('detectAccessRestriction flags login, paywall, and CAPTCHA gates without bypassing', () => {
  const loginDoc = createDoc(
    `<html><head><title>Sign in</title></head><body><form><input type="password" /></form></body></html>`,
    'https://portal.example.org/login'
  );
  assert.equal(detectAccessRestriction(loginDoc).accessRestricted, true);

  const captchaDoc = createDoc(
    `<html><body><div id="challenge-running">Checking your browser before accessing</div></body></html>`
  );
  assert.equal(detectAccessRestriction(captchaDoc).accessRestricted, true);

  const paywallDoc = createDoc(
    `<html><body><div class="paywall-modal">Subscribe to continue reading</div></body></html>`
  );
  assert.equal(detectAccessRestriction(paywallDoc).accessRestricted, true);

  const publicWithSidebarLogin = createDoc(
    `<html><head><title>Public Asset Page</title></head><body>
      <aside><form><h2>User login</h2><input type="text" /><input type="password" /></form></aside>
      <main><p>${'Public documentation and asset licensing details. '.repeat(20)}</p></main>
    </body></html>`,
    'https://assets.example.org/content/item-1'
  );
  assert.equal(detectAccessRestriction(publicWithSidebarLogin).accessRestricted, false);
});
