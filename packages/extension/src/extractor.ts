import {
  isHttpUrl,
  normalizeUrl,
  type ExtractedLink,
  type ExtractedPage,
  type ExtractedTable,
  type HeadingNode,
  type PageLinksResult,
  type PageMetadata,
  type PageTablesResult,
} from '@iota-research/shared';

export interface ExtractContentOptions {
  tabId: number;
  offset?: number;
  maxChars?: number;
}

export interface ExtractLinksOptions {
  tabId: number;
  filterText?: string;
  internalOnly?: boolean;
  externalOnly?: boolean;
  offset?: number;
  limit?: number;
}

export interface ExtractTablesOptions {
  tabId: number;
  tableIndex?: number;
  rowOffset?: number;
  maxRows?: number;
}

function cleanText(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return raw.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

function isElementHidden(el: Element): boolean {
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden) {
    return true;
  }
  const ariaHidden = el.getAttribute?.('aria-hidden');
  if (ariaHidden === 'true') {
    return true;
  }
  const styleAttr = el.getAttribute?.('style')?.toLowerCase() ?? '';
  if (
    styleAttr.includes('display:none') ||
    styleAttr.includes('display: none') ||
    styleAttr.includes('visibility:hidden') ||
    styleAttr.includes('visibility: hidden')
  ) {
    return true;
  }
  return false;
}

function shouldSkipTag(tagName: string): boolean {
  const upper = tagName.toUpperCase();
  return (
    upper === 'SCRIPT' ||
    upper === 'STYLE' ||
    upper === 'NOSCRIPT' ||
    upper === 'TEMPLATE' ||
    upper === 'SVG' ||
    upper === 'CANVAS'
  );
}

function isCredentialElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (type === 'password' || type === 'hidden') {
      return true;
    }
  }
  return false;
}

function extractReadableTextFromRoot(root: Element): string {
  const chunks: string[] = [];
  const blockTags = new Set([
    'ADDRESS',
    'ARTICLE',
    'ASIDE',
    'BLOCKQUOTE',
    'DD',
    'DIV',
    'DL',
    'DT',
    'FIGCAPTION',
    'FIGURE',
    'FOOTER',
    'FORM',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HEADER',
    'HR',
    'LI',
    'MAIN',
    'NAV',
    'OL',
    'P',
    'PRE',
    'SECTION',
    'TABLE',
    'TR',
    'UL',
  ]);

  function walk(node: Node): void {
    if (node.nodeType === 3) {
      const text = node.textContent ?? '';
      if (text.trim()) {
        chunks.push(text.replace(/\s+/g, ' '));
      }
      return;
    }

    if (node.nodeType !== 1) {
      return;
    }

    const el = node as Element;
    if (shouldSkipTag(el.tagName) || isElementHidden(el) || isCredentialElement(el)) {
      return;
    }

    if (el.tagName.toUpperCase() === 'BR') {
      chunks.push('\n');
      return;
    }

    const isBlock = blockTags.has(el.tagName.toUpperCase());
    if (isBlock) {
      chunks.push('\n');
    }

    const children = el.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      walk(children[i]);
    }

    if (isBlock) {
      chunks.push('\n');
    }
  }

  walk(root);

  return chunks
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function findPrimaryContentRoot(doc: Document): Element | null {
  const candidates = [
    doc.querySelector('main'),
    doc.querySelector('article'),
    doc.querySelector('[role="main"]'),
  ].filter((el): el is Element => el !== null);

  for (const candidate of candidates) {
    const text = extractReadableTextFromRoot(candidate);
    if (text.length >= 200) {
      return candidate;
    }
  }

  return doc.body ?? doc.documentElement;
}

export function detectAccessRestriction(doc: Document): {
  accessRestricted: boolean;
  restrictionReason?: string;
} {
  const bodyText = cleanText(doc.body?.textContent ?? '').toLowerCase();
  const urlLower = (doc.location?.href ?? '').toLowerCase();
  const titleLower = cleanText(doc.title).toLowerCase();

  // Anti-bot / CAPTCHA gates
  const captchaSelectors = [
    '#challenge-running',
    '#cf-challenge-running',
    'form[action*="challenge"]',
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="challenges.cloudflare.com"]',
    '.g-recaptcha',
    '.h-captcha',
  ];
  const hasCaptchaEl = captchaSelectors.some((sel) => doc.querySelector(sel) !== null);
  const captchaTextCue =
    bodyText.includes('verify you are human') ||
    bodyText.includes('checking your browser before accessing') ||
    bodyText.includes('attention required! | cloudflare');
  if ((hasCaptchaEl && bodyText.length < 1500) || captchaTextCue) {
    return {
      accessRestricted: true,
      restrictionReason: 'Anti-bot or CAPTCHA verification gate detected.',
    };
  }

  // Login / credential wall
  const passwordInputs = Array.from(doc.querySelectorAll('input[type="password"]'));
  const hasPasswordField = passwordInputs.length > 0;
  if (hasPasswordField) {
    const formTextLength = Array.from(doc.querySelectorAll('form')).reduce(
      (sum, form) => sum + cleanText(form.textContent).length,
      0
    );
    const nonFormLength = Math.max(0, bodyText.length - formTextLength);
    const loginCue =
      urlLower.includes('/login') ||
      urlLower.includes('/signin') ||
      titleLower.includes('sign in') ||
      titleLower.includes('log in') ||
      bodyText.includes('sign in to continue') ||
      bodyText.includes('log in to continue');
    const passwordOutsideNavOrSidebar = passwordInputs.some(
      (input) => input.closest('aside, nav, header, footer') === null
    );
    if (
      loginCue ||
      nonFormLength < 350 ||
      (passwordOutsideNavOrSidebar && nonFormLength < 700)
    ) {
      return {
        accessRestricted: true,
        restrictionReason: 'Login or authentication wall detected.',
      };
    }
  }

  // Paywall / subscription wall
  const hasPaywallEl =
    doc.querySelector('[class*="paywall"], [id*="paywall"]') !== null;
  const paywallTextCue =
    bodyText.includes('subscribe to continue reading') ||
    bodyText.includes('this article is for subscribers only') ||
    bodyText.includes('become a member to read');
  if (hasPaywallEl || paywallTextCue) {
    return {
      accessRestricted: true,
      restrictionReason: 'Paywall or subscription restriction detected.',
    };
  }

  return { accessRestricted: false };
}

export function extractMetadata(doc: Document): PageMetadata {
  const getMeta = (selector: string): string | undefined => {
    const el = doc.querySelector(selector);
    const content = cleanText(el?.getAttribute('content'));
    return content || undefined;
  };

  const canonicalEl = doc.querySelector('link[rel="canonical"]');
  const canonicalUrl = cleanText(canonicalEl?.getAttribute('href')) || undefined;
  const keywordsRaw = getMeta('meta[name="keywords"]');
  const keywords = keywordsRaw
    ? keywordsRaw
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean)
    : undefined;
  const language =
    cleanText(doc.documentElement?.getAttribute('lang')) || undefined;

  return {
    description:
      getMeta('meta[name="description"]') ??
      getMeta('meta[property="og:description"]'),
    author:
      getMeta('meta[name="author"]') ??
      getMeta('meta[property="article:author"]'),
    publishedAt:
      getMeta('meta[property="article:published_time"]') ??
      getMeta('meta[name="publish-date"]') ??
      getMeta('meta[name="date"]'),
    siteName: getMeta('meta[property="og:site_name"]'),
    language,
    canonicalUrl,
    keywords,
  };
}

export function extractHeadings(doc: Document): HeadingNode[] {
  const headingEls = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  const headings: HeadingNode[] = [];
  for (const el of headingEls) {
    if (isElementHidden(el)) {
      continue;
    }
    const text = cleanText(el.textContent);
    if (!text) {
      continue;
    }
    const level = Number.parseInt(el.tagName.slice(1), 10);
    const id = cleanText(el.getAttribute('id')) || undefined;
    headings.push({ level, text, ...(id ? { id } : {}) });
  }
  return headings;
}

function findNearestHeadingText(el: Element): string | undefined {
  let cursor: Element | null = el;
  while (cursor) {
    let sibling = cursor.previousElementSibling;
    while (sibling) {
      if (/^H[1-6]$/.test(sibling.tagName)) {
        const txt = cleanText(sibling.textContent);
        if (txt) {
          return txt;
        }
      }
      const nestedHeadings = sibling.querySelectorAll('h1, h2, h3, h4, h5, h6');
      if (nestedHeadings.length > 0) {
        const txt = cleanText(nestedHeadings[nestedHeadings.length - 1].textContent);
        if (txt) {
          return txt;
        }
      }
      sibling = sibling.previousElementSibling;
    }
    cursor = cursor.parentElement;
  }
  return undefined;
}

export function extractPageContent(
  doc: Document,
  options: ExtractContentOptions
): ExtractedPage {
  const collectedAt = new Date().toISOString();
  const offset = Math.max(0, options.offset ?? 0);
  const maxChars = Math.min(100000, Math.max(500, options.maxChars ?? 20000));
  const restriction = detectAccessRestriction(doc);

  const root = findPrimaryContentRoot(doc);
  const fullText = root ? extractReadableTextFromRoot(root) : '';
  const slice = fullText.slice(offset, offset + maxChars);
  const nextOffset =
    offset + slice.length < fullText.length ? offset + slice.length : null;

  return {
    tabId: options.tabId,
    url: doc.location?.href ?? '',
    title: cleanText(doc.title),
    collectedAt,
    headings: extractHeadings(doc),
    text: slice,
    totalTextLength: fullText.length,
    offset,
    nextOffset,
    hasMore: nextOffset !== null,
    metadata: extractMetadata(doc),
    ...(restriction.accessRestricted
      ? {
          accessRestricted: true,
          restrictionReason: restriction.restrictionReason,
        }
      : {}),
  };
}

export function extractPageLinks(
  doc: Document,
  options: ExtractLinksOptions
): PageLinksResult {
  const collectedAt = new Date().toISOString();
  const pageUrl = doc.location?.href ?? '';
  let pageHost = '';
  try {
    pageHost = new URL(pageUrl).hostname.toLowerCase();
  } catch {
    pageHost = '';
  }

  const restriction = detectAccessRestriction(doc);
  const anchorEls = Array.from(doc.querySelectorAll('a[href]'));
  const seen = new Set<string>();
  const allLinks: ExtractedLink[] = [];

  for (const anchor of anchorEls) {
    if (isElementHidden(anchor)) {
      continue;
    }
    const rawHref = anchor.getAttribute('href')?.trim() ?? '';
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.toLowerCase().startsWith('javascript:')
    ) {
      continue;
    }

    let resolved: URL;
    try {
      resolved = new URL(rawHref, doc.baseURI || pageUrl);
    } catch {
      continue;
    }

    if (!isHttpUrl(resolved.toString())) {
      continue;
    }

    const href = resolved.toString();
    const text = cleanText(anchor.textContent) || cleanText(anchor.getAttribute('aria-label')) || href;
    const title = cleanText(anchor.getAttribute('title')) || undefined;
    const isExternal = pageHost
      ? resolved.hostname.toLowerCase() !== pageHost
      : false;
    const sectionHeading = findNearestHeadingText(anchor);

    const dedupeKey = `${normalizeUrl(href)}|${text.toLowerCase()}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);

    if (options.internalOnly && isExternal) {
      continue;
    }
    if (options.externalOnly && !isExternal) {
      continue;
    }
    if (options.filterText?.trim()) {
      const needle = options.filterText.trim().toLowerCase();
      const hay = `${text} ${href} ${sectionHeading ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) {
        continue;
      }
    }

    allLinks.push({
      text,
      href,
      ...(title ? { title } : {}),
      isExternal,
      ...(sectionHeading ? { sectionHeading } : {}),
    });
  }

  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.min(500, Math.max(1, options.limit ?? 100));
  const paged = allLinks.slice(offset, offset + limit);

  return {
    tabId: options.tabId,
    url: pageUrl,
    title: cleanText(doc.title),
    collectedAt,
    totalLinks: allLinks.length,
    offset,
    hasMore: offset + paged.length < allLinks.length,
    links: paged,
    ...(restriction.accessRestricted
      ? {
          accessRestricted: true,
          restrictionReason: restriction.restrictionReason,
        }
      : {}),
  };
}

function readRowCells(tr: Element): string[] {
  const cells = Array.from(tr.children).filter(
    (c) => c.tagName.toUpperCase() === 'TH' || c.tagName.toUpperCase() === 'TD'
  );
  const values: string[] = [];
  for (const cell of cells) {
    const text = cleanText(cell.textContent);
    const colspanRaw = cell.getAttribute('colspan');
    const colspan = colspanRaw ? Math.max(1, Number.parseInt(colspanRaw, 10) || 1) : 1;
    values.push(text);
    for (let i = 1; i < colspan; i += 1) {
      values.push('');
    }
  }
  return values;
}

export function extractPageTables(
  doc: Document,
  options: ExtractTablesOptions
): PageTablesResult {
  const collectedAt = new Date().toISOString();
  const restriction = detectAccessRestriction(doc);
  const rowOffset = Math.max(0, options.rowOffset ?? 0);
  const maxRows = Math.min(1000, Math.max(1, options.maxRows ?? 200));

  const tableEls = Array.from(doc.querySelectorAll('table'));
  const parsedTables: ExtractedTable[] = [];

  for (const table of tableEls) {
    if (isElementHidden(table)) {
      continue;
    }

    const allRows = Array.from(table.querySelectorAll('tr')).filter((tr) => {
      // Only include rows owned by this table, not nested sub-tables
      const closestTable = tr.closest('table');
      return closestTable === table;
    });

    if (allRows.length === 0) {
      continue;
    }

    const theadRows = allRows.filter(
      (tr) => tr.parentElement?.tagName.toUpperCase() === 'THEAD'
    );

    let headers: string[] = [];
    let bodyRowEls: Element[] = [];

    if (theadRows.length > 0) {
      headers = readRowCells(theadRows[theadRows.length - 1]);
      bodyRowEls = allRows.filter(
        (tr) => tr.parentElement?.tagName.toUpperCase() !== 'THEAD'
      );
    } else {
      const firstRowCells = Array.from(allRows[0].children).filter(
        (c) =>
          c.tagName.toUpperCase() === 'TH' || c.tagName.toUpperCase() === 'TD'
      );
      const allTh =
        firstRowCells.length > 0 &&
        firstRowCells.every((c) => c.tagName.toUpperCase() === 'TH');
      if (allTh) {
        headers = readRowCells(allRows[0]);
        bodyRowEls = allRows.slice(1);
      } else {
        const firstValues = readRowCells(allRows[0]);
        headers = firstValues.map((_, idx) => `Column ${idx + 1}`);
        bodyRowEls = allRows;
      }
    }

    const bodyRows = bodyRowEls
      .map((tr) => readRowCells(tr))
      .filter((cells) => cells.some((c) => c.length > 0));

    // Skip single-cell layout tables with no meaningful headers/rows
    if (headers.length <= 1 && bodyRows.length === 0) {
      continue;
    }

    const columnCount = Math.max(
      headers.length,
      ...bodyRows.map((r) => r.length),
      1
    );
    const normalizedHeaders = Array.from(
      { length: columnCount },
      (_, idx) => headers[idx] || `Column ${idx + 1}`
    );

    const slicedRows = bodyRows
      .slice(rowOffset, rowOffset + maxRows)
      .map((r) =>
        Array.from({ length: columnCount }, (_, idx) => r[idx] ?? '')
      );

    const caption = cleanText(table.querySelector('caption')?.textContent) || undefined;
    const nearbyHeading = findNearestHeadingText(table);
    const index = parsedTables.length;

    parsedTables.push({
      index,
      ...(caption ? { caption } : {}),
      ...(nearbyHeading ? { nearbyHeading } : {}),
      headers: normalizedHeaders,
      rows: slicedRows,
      totalRows: bodyRows.length,
      offset: rowOffset,
      truncated: rowOffset + slicedRows.length < bodyRows.length,
    });
  }

  const selectedTables =
    options.tableIndex !== undefined
      ? parsedTables.filter((t) => t.index === options.tableIndex)
      : parsedTables;

  return {
    tabId: options.tabId,
    url: doc.location?.href ?? '',
    title: cleanText(doc.title),
    collectedAt,
    totalTables: parsedTables.length,
    tables: selectedTables,
    ...(restriction.accessRestricted
      ? {
          accessRestricted: true,
          restrictionReason: restriction.restrictionReason,
        }
      : {}),
  };
}
