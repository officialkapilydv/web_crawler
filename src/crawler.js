'use strict';

const { chromium } = require('playwright');
const config = require('./config');
const { normalizeUrl, isSameDomain, isCrawlableUrl } = require('./urlUtils');
const { loadRobots } = require('./robots');
const { classifyPage } = require('./classifier');
const { extractProduct, NA } = require('./extractor');
const llm = require('./llm');

/**
 * Snapshot everything we need from the live page in a single evaluate() call.
 * Runs in the browser context — keep it self-contained (no outer-scope refs).
 */
function collectPageData() {
  const PRICE_RE = /(?:[$€£₹¥]|USD|EUR|GBP|INR|AUD|CAD)\s?\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?|\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?\s?(?:[$€£₹¥]|USD|EUR|GBP|INR)/i;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  const meta = (sel) => {
    const el = document.querySelector(sel);
    return el ? el.getAttribute('content') || '' : '';
  };

  // --- JSON-LD ---
  const jsonLdRaw = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((s) => s.textContent || '')
    .filter(Boolean)
    .slice(0, 20);

  // --- Add to cart / buy now ---
  const buttonish = [...document.querySelectorAll('button, [role="button"], input[type="submit"], a.btn, a[class*="button"], a[class*="btn"]')];
  const cartRe = /add to (cart|bag|basket)|buy now|add to trolley|purchase now|in den warenkorb|ajouter au panier/i;
  const hasCartButton = buttonish.some(
    (b) => cartRe.test(clean(b.textContent)) || cartRe.test(b.getAttribute('aria-label') || '') || cartRe.test(b.value || '')
  ) || Boolean(document.querySelector('form[action*="/cart/add"], [name="add-to-cart"], [data-add-to-cart], #AddToCart, .add-to-cart, .add_to_cart_button'));

  // --- Price elements ---
  const priceEls = [...document.querySelectorAll('[itemprop="price"], [data-price], .price, [class*="price" i], [id*="price" i]')].slice(0, 60);
  const priceTexts = priceEls
    .map((el) => clean(el.getAttribute('content') || el.textContent))
    .filter((t) => t && t.length < 80);

  // --- Product tiles (listing detector) ---
  // Deliberately excludes broad matches like article[class*="product"] — those
  // also hit the main container of a product DETAIL page (e.g. .product_page).
  const tileSelectors =
    'li.product, .product-card, .product-item, .product-tile, .product_pod, .productcard, .grid-product, [class*="product-card" i], [class*="product-tile" i], [class*="product-item" i], [data-product-handle]';
  let productTileCount = 0;
  try {
    const tiles = document.querySelectorAll(tileSelectors);
    // Only count tiles that contain a link — genuine listing tiles link out to products
    productTileCount = [...tiles].filter((t) => t.querySelector('a[href]')).length;
  } catch { /* bad selector on exotic DOMs */ }

  // --- Body text ---
  const bodyClone = document.body ? document.body.cloneNode(true) : null;
  if (bodyClone) {
    bodyClone.querySelectorAll('script, style, noscript, svg, nav, footer, header, iframe').forEach((el) => el.remove());
  }
  const fullText = bodyClone ? clean(bodyClone.innerText || bodyClone.textContent) : '';
  const priceMatchCount = (fullText.match(new RegExp(PRICE_RE.source, 'gi')) || []).length;

  // --- Links (same-page anchors resolved to absolute) ---
  const links = [...new Set(
    [...document.querySelectorAll('a[href]')]
      .map((a) => a.href)
      .filter((h) => h && (h.startsWith('http://') || h.startsWith('https://')))
  )].slice(0, 500);

  // --- DOM fallback extraction for product fields ---
  const h1 = document.querySelector('h1');
  const optionValues = (nameRe) => {
    const values = new Set();
    for (const sel of document.querySelectorAll('select')) {
      const label = (sel.getAttribute('name') || '') + ' ' + (sel.getAttribute('id') || '') + ' ' +
        (sel.getAttribute('data-option-name') || '') + ' ' + (sel.closest('label, .selector-wrapper, .product-form__input')?.textContent || '');
      if (nameRe.test(label)) {
        [...sel.options].forEach((o) => {
          const v = clean(o.textContent);
          if (v && !/^(choose|select|pick|--)/i.test(v)) values.add(v);
        });
      }
    }
    // swatch-style inputs/labels
    for (const wrapper of document.querySelectorAll('fieldset, .swatch, [class*="swatch" i], [class*="variant" i], .product-form__input')) {
      const legend = clean(wrapper.querySelector('legend, .form__label, label')?.textContent || wrapper.getAttribute('data-option-name') || '');
      if (nameRe.test(legend)) {
        wrapper.querySelectorAll('input[type="radio"] + label, label, [data-value]').forEach((el) => {
          const v = clean(el.getAttribute('data-value') || el.textContent);
          if (v && v.length < 40) values.add(v);
        });
      }
    }
    return [...values].slice(0, 30);
  };

  let domPrice = meta('meta[property="product:price:amount"]');
  const priceCur = meta('meta[property="product:price:currency"]');
  if (domPrice && priceCur) domPrice = `${domPrice} ${priceCur}`;
  if (!domPrice) {
    const hit = priceTexts.find((t) => PRICE_RE.test(t));
    if (hit) domPrice = (hit.match(new RegExp(PRICE_RE.source, 'i')) || [''])[0];
  }

  const crumbs = [...document.querySelectorAll('nav[aria-label*="readcrumb" i] a, .breadcrumb a, .breadcrumbs a, [class*="breadcrumb" i] a')]
    .map((a) => clean(a.textContent))
    .filter((t) => t && !/^home$/i.test(t))
    .slice(0, 6);

  return {
    url: location.href,
    title: document.title || '',
    jsonLdRaw,
    ogType: meta('meta[property="og:type"]'),
    hasCartButton,
    priceTexts: priceTexts.slice(0, 20),
    priceMatchCount,
    productTileCount,
    visibleTextSample: fullText.slice(0, 3000),
    textContent: fullText.slice(0, 20000),
    links,
    dom: {
      title: clean(meta('meta[property="og:title"]')) || (h1 ? clean(h1.textContent) : ''),
      description: clean(meta('meta[name="description"]') || meta('meta[property="og:description"]')),
      price: clean(domPrice),
      sizes: optionValues(/size|talla|größe|taille/i),
      colors: optionValues(/colou?r|farbe|couleur/i),
      category: crumbs.join(' > ')
    }
  };
}

const BLOCK_TITLE_RE = /just a moment|attention required|access denied|verify you are human|are you a robot|captcha|cloudflare|ddos protection|security check|请稍候/i;

// Queue prioritization: URLs that look like product detail pages are crawled
// first, so small page budgets aren't burned entirely on category pages.
const PRODUCT_URL_RE = /\/(product|item|itm|dp|sku|prod)s?\/[^/?#]+/i;
const LISTING_URL_RE = /\/(category|categories|collections?|search|tag|brand|page|browse|shop|catalog|store)s?(\/|\?|$)|[?&]page=/i;

/**
 * 2 = explicit product path (/product/..., /item/...) — crawl first
 * 1 = product-looking slug (3+ hyphenated words) — crawl second
 * 0 = everything else (incl. anything under a listing-style path segment)
 * Category slugs like /browse/bitter-gourd-seeds also have long slugs, which
 * is why explicit product paths get their own tier above the slug guess.
 */
function urlPriority(url) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return 0;
  }
  if (PRODUCT_URL_RE.test(pathname)) return 2;
  if (LISTING_URL_RE.test(pathname)) return 0;
  // Long slug segment (3+ hyphen/underscore-separated words) reads like a product name
  const segments = pathname.split('/').filter((s) => s && !/^index\.(html?|php)$/i.test(s));
  const last = segments[segments.length - 1] || '';
  return /^[\w%]+(?:[-_][\w%]+){2,}(?:\.(html?|php))?$/i.test(last) ? 1 : 0;
}

class Crawler {
  /**
   * @param {string} startUrl
   * @param {number} maxPages
   * @param {object} hooks  { onProgress(progress), log(message) }
   */
  constructor(startUrl, maxPages, hooks = {}) {
    this.startUrl = startUrl;
    this.maxPages = Math.min(maxPages || config.defaultMaxPages, config.hardMaxPages);
    this.log = hooks.log || (() => {});
    this.onProgress = hooks.onProgress || (() => {});
    this.cancelled = false;

    this.queueTop = [];          // explicit product paths (crawled first)
    this.queueMed = [];          // product-looking slugs
    this.queueNorm = [];         // everything else
    this.seen = new Set();       // normalized URLs queued or visited
    this.products = new Map();   // normalized URL -> product record (dedupe)
    this.pagesCrawled = 0;
    this.pagesSkipped = 0;
    this.llmCalls = 0;
    this.stats = { product: 0, listing: 0, other: 0, unknown: 0, blocked: 0, errors: 0 };

    // Adaptive rate-limit handling (HTTP 429/503)
    this.backoffUntil = 0;         // all workers pause until this timestamp
    this.extraDelayMs = 0;         // added to the politeness delay after 429s
    this.serialMode = false;       // one request at a time once throttled
    this.slotBusy = false;
    this.consecutive429 = 0;       // site-wide streak — drives exponential waits
    this.rateLimitRetries = new Map(); // url -> retry attempts
  }

  /** In serial mode only one worker may fetch at a time. */
  async acquireSlot() {
    if (!this.serialMode) return null;
    while (this.slotBusy && !this.cancelled) await sleep(200);
    this.slotBusy = true;
    return () => { this.slotBusy = false; };
  }

  cancel() {
    this.cancelled = true;
  }

  enqueue(rawUrl, base) {
    if (this.seen.size >= Math.max(this.maxPages * 20, 2000)) return; // cap frontier memory
    const norm = normalizeUrl(rawUrl, base);
    if (!norm || this.seen.has(norm)) return;
    if (!isSameDomain(norm, this.startUrl)) return;
    if (!isCrawlableUrl(norm)) return;
    this.seen.add(norm);
    this.queueFor(norm).push(norm);
  }

  queueFor(url) {
    const priority = urlPriority(url);
    return priority === 2 ? this.queueTop : priority === 1 ? this.queueMed : this.queueNorm;
  }

  dequeue() {
    return this.queueTop.shift() || this.queueMed.shift() || this.queueNorm.shift();
  }

  get queueLength() {
    return this.queueTop.length + this.queueMed.length + this.queueNorm.length;
  }

  reportProgress() {
    this.onProgress({
      pagesCrawled: this.pagesCrawled,
      productsFound: this.products.size,
      queued: this.queueLength,
      skipped: this.pagesSkipped,
      stats: { ...this.stats }
    });
  }

  async run() {
    const startNorm = normalizeUrl(this.startUrl);
    if (!startNorm) throw new Error(`Invalid start URL: ${this.startUrl}`);
    this.startUrl = startNorm;

    this.robots = await loadRobots(this.startUrl, this.log);
    if (!this.robots.isAllowed(this.startUrl)) {
      this.log(`SKIPPED SITE: robots.txt disallows crawling ${this.startUrl}`);
      return { products: [], pagesCrawled: 0, skippedSite: true, reason: 'robots.txt disallows the start URL' };
    }

    this.browser = await chromium.launch({ headless: true });
    this.context = await this.browser.newContext({
      userAgent: config.userAgent,
      viewport: { width: 1366, height: 900 },
      locale: 'en-US'
    });
    // Skip heavy resources — we only need the DOM.
    await this.context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') return route.abort();
      return route.continue();
    });

    this.seen.add(startNorm);
    this.queueNorm.push(startNorm);

    try {
      const workers = [];
      for (let i = 0; i < config.concurrency; i++) workers.push(this.worker(i));
      await Promise.all(workers);
    } finally {
      await this.browser.close().catch(() => {});
    }

    this.reportProgress();
    return {
      products: [...this.products.values()],
      pagesCrawled: this.pagesCrawled,
      skippedSite: false,
      stats: this.stats
    };
  }

  async worker(id) {
    const page = await this.context.newPage();
    try {
      while (!this.cancelled) {
        if (this.pagesCrawled >= this.maxPages) break;
        const url = this.dequeue();
        if (!url) {
          // Queue may refill while other workers are mid-page.
          const anyBudgetLeft = this.pagesCrawled < this.maxPages;
          if (!anyBudgetLeft) break;
          const stillWorking = this.inFlight > 0;
          if (!stillWorking && this.queueLength === 0) break;
          await sleep(300);
          continue;
        }
        if (!this.robots.isAllowed(url)) {
          this.pagesSkipped++;
          this.log(`skip (robots.txt): ${url}`);
          continue;
        }

        // Global backoff gate: when the site rate-limits us, every worker waits.
        while (Date.now() < this.backoffUntil && !this.cancelled) await sleep(500);
        if (this.cancelled) break;
        const releaseSlot = await this.acquireSlot(); // serial mode after throttling
        // Re-check the gate: another worker may have hit a 429 while we queued
        // for the slot — without this, waiting workers slip past the pause.
        while (Date.now() < this.backoffUntil && !this.cancelled) await sleep(500);
        if (this.cancelled) { if (releaseSlot) releaseSlot(); break; }

        this.inFlight = (this.inFlight || 0) + 1;
        this.pagesCrawled++;
        try {
          await this.processPage(page, url);
        } catch (err) {
          this.stats.errors++;
          this.log(`error: ${url} — ${err.message.split('\n')[0]}`);
        } finally {
          this.inFlight--;
          if (releaseSlot) releaseSlot();
        }
        this.reportProgress();
        await sleep(config.requestDelayMs + this.extraDelayMs);
      }
    } finally {
      await page.close().catch(() => {});
    }
  }

  async navigate(page, url) {
    let lastErr;
    for (let attempt = 0; attempt <= config.navigationRetries; attempt++) {
      try {
        const response = await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: config.pageTimeoutMs
        });
        // Give SPAs a moment to hydrate; don't fail if the network never settles.
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        return response;
      } catch (err) {
        lastErr = err;
        if (attempt < config.navigationRetries) {
          this.log(`retrying (${attempt + 1}): ${url}`);
          await sleep(1000);
        }
      }
    }
    throw lastErr;
  }

  async processPage(page, url) {
    const response = await this.navigate(page, url);
    const status = response ? response.status() : 0;

    if (status === 429 || status === 503) {
      // Rate limited — back off and retry instead of wasting the page budget.
      const attempts = (this.rateLimitRetries.get(url) || 0) + 1;
      this.rateLimitRetries.set(url, attempts);
      this.consecutive429++;

      const retryAfter = parseInt(response.headers()['retry-after'], 10);
      // The wait grows with the SITE-WIDE streak of rate limits (10s → 20s →
      // 40s → 80s → 120s) and resets once a page succeeds — this converges on
      // whatever request rate the site's limiter actually refills at.
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 180000)
        : Math.min(10000 * 2 ** Math.min(this.consecutive429 - 1, 4), 120000);
      this.backoffUntil = Math.max(this.backoffUntil, Date.now() + waitMs);
      this.extraDelayMs = Math.min(this.extraDelayMs + 750, 5000); // stay slower from now on
      if (!this.serialMode) {
        this.serialMode = true; // parallel bursts re-trigger limiters — go single-file
        this.log('site is throttling us — switching to one request at a time');
      }
      this.reportProgress();

      if (attempts <= 5) {
        this.pagesCrawled--; // refund the budget — the page wasn't really crawled
        this.queueFor(url).push(url);
        this.log(`rate limited (HTTP ${status}) — pausing ${Math.round(waitMs / 1000)}s, will retry: ${url}`);
      } else {
        this.stats.blocked++;
        this.pagesSkipped++;
        this.log(`skip (HTTP ${status} after ${attempts - 1} retries — site is heavily rate-limiting this IP): ${url}`);
      }
      return;
    }
    if (status === 403) {
      this.stats.blocked++;
      this.pagesSkipped++;
      this.log(`skip (HTTP 403 — likely blocked): ${url}`);
      return;
    }
    if (status >= 400) {
      this.pagesSkipped++;
      this.log(`skip (HTTP ${status}): ${url}`);
      return;
    }

    const contentType = response ? (response.headers()['content-type'] || '') : '';
    if (contentType && !contentType.includes('html')) {
      this.pagesSkipped++;
      return;
    }

    this.consecutive429 = 0; // page succeeded — reset the site-wide streak

    const pageData = await page.evaluate(collectPageData);

    if (BLOCK_TITLE_RE.test(pageData.title)) {
      this.stats.blocked++;
      this.pagesSkipped++;
      this.log(`skip (bot challenge page: "${pageData.title.slice(0, 60)}"): ${url}`);
      return;
    }

    // The final URL may differ after redirects — dedupe on it too.
    const finalNorm = normalizeUrl(pageData.url) || url;
    this.seen.add(finalNorm);

    // Always harvest links first: listing/other pages are ignored as data
    // sources but followed to reach product pages (unbounded depth).
    for (const link of pageData.links) this.enqueue(link, pageData.url);

    let result = classifyPage(pageData);

    if (result.verdict === 'unknown' && llm.isEnabled() && this.llmCalls < config.llm.maxCallsPerJob) {
      this.llmCalls++;
      const llmResult = await llm.classifyAndExtract({ url: finalNorm, textContent: pageData.textContent }, this.log);
      if (llmResult) {
        if (llmResult.page_type === 'product') {
          const p = llmResult.product || {};
          this.addProduct(finalNorm, {
            title: p.title || NA,
            description: (p.description || '').slice(0, 2000) || NA,
            sizes: (p.sizes || []).join(', ') || NA,
            colors: (p.colors || []).join(', ') || NA,
            price: p.price || NA,
            category: p.category || NA,
            url: finalNorm,
            source: 'llm'
          });
          this.stats.product++;
          this.log(`product (LLM): ${finalNorm}`);
          return;
        }
        result = { verdict: llmResult.page_type, reason: 'LLM classification' };
      }
    }

    this.stats[result.verdict] = (this.stats[result.verdict] || 0) + 1;

    if (result.verdict === 'product') {
      const product = extractProduct({ ...pageData, url: finalNorm }, result.productJsonLd, result.breadcrumb);
      this.addProduct(finalNorm, product);
      this.log(`product (${result.reason}): ${finalNorm}`);
    } else if (result.verdict === 'listing') {
      this.log(`listing (following links only): ${finalNorm}`);
    }
  }

  addProduct(normUrl, product) {
    if (!this.products.has(normUrl)) this.products.set(normUrl, product);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { Crawler };
