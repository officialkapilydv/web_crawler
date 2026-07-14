# Product Crawler

A Node.js web app that crawls a website, identifies **product detail pages**, extracts product data, and exports everything to a downloadable **Excel (.xlsx)** file — with a live-progress web UI and background job queue.

## Features

- **Web UI** — submit a URL + max page count, watch live progress (pages crawled / products found), download the Excel when done, and browse job history.
- **Background jobs** — crawls run in a FIFO job queue; the browser polls a status API, nothing blocks.
- **Same-domain BFS crawl** with Playwright (handles JavaScript-heavy SPAs), concurrency limit, per-page 30s timeout, one retry, and a politeness delay.
- **Hybrid page classification**
  - *Tier 1 (free, rule-based):* JSON-LD `@type: Product` (single = product page, multiple = listing), `og:type=product`, price patterns + add-to-cart buttons, product-tile counting for listings.
  - *Tier 2 (optional LLM):* inconclusive pages are sent to an LLM (Groq free tier by default, or the Anthropic API), which classifies the page **and** extracts fields in one strict-JSON call. Fully optional — disabled by default.
- **Listing pages are ignored as data but followed for links** (unlimited depth until the page budget runs out).
- **Extraction preference:** JSON-LD Product schema → CSS/meta fallbacks (incl. variant selects & swatches for sizes/colours) → LLM. Missing fields become `N/A`.
- **Deduplication** by normalized URL (fragments and tracking params like `utm_*`, `gclid`, `fbclid` stripped).
- **Respects robots.txt** (RFC 9309 longest-match rules); blocked sites (robots disallow, Cloudflare challenges, CAPTCHAs, 403/429/503) are skipped gracefully and logged — never crash the job.
- **Excel export** via exceljs: one sheet named after the site's domain (plus a Summary sheet with crawl stats). Zero-product crawls still produce a workbook with a summary row.

## Setup

Requires **Node.js 18+**.

```bash
npm install          # also downloads the Playwright Chromium browser (postinstall)
copy .env.example .env    # (Windows) — or `cp` on macOS/Linux
npm start
```

Open **http://localhost:3000**, enter a website URL and a max page count (default 50), and click **Start crawl**.

> If the Chromium download was skipped for any reason, run `npx playwright install chromium`.

### Enabling the LLM fallback (Tier 2)

**Groq (free tier — default provider).** Get a free API key at <https://console.groq.com/keys>, then edit `.env`:

```env
LLM_ENABLED=true
LLM_PROVIDER=groq
GROQ_API_KEY=gsk_...
GROQ_MODEL=llama-3.3-70b-versatile   # any Groq model ID
```

**Anthropic (Claude)** — switch providers in `.env`:

```env
LLM_ENABLED=true
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-opus-4-8
```

The LLM is only called for pages the heuristics can't classify, with page text truncated to `LLM_MAX_INPUT_CHARS` and capped at `LLM_MAX_CALLS_PER_JOB` calls per crawl, so usage stays small. With `LLM_ENABLED=false` the tool runs fully rule-based.

## API

| Method | Path                     | Description                                  |
|--------|--------------------------|----------------------------------------------|
| POST   | `/api/jobs`              | Start a crawl. Body: `{ "url", "maxPages" }` |
| GET    | `/api/jobs`              | Job history (newest first)                   |
| GET    | `/api/jobs/:id`          | Job status, progress, and recent logs        |
| POST   | `/api/jobs/:id/cancel`   | Cancel a queued/running job                  |
| GET    | `/api/jobs/:id/download` | Download the generated `.xlsx`               |

Generated files are stored in `exports/`.

## Extracted fields

| Column           | Sources (in order)                                             |
|------------------|----------------------------------------------------------------|
| Title            | JSON-LD `name` → `og:title` → `<h1>`                           |
| Description      | JSON-LD `description` → meta description                       |
| Sizes            | JSON-LD offers/variants → size `<select>`/swatches             |
| Colours          | JSON-LD offers/variants → colour `<select>`/swatches           |
| Price            | JSON-LD offers (incl. AggregateOffer ranges) → price meta/DOM  |
| Product Category | JSON-LD `category` → BreadcrumbList → breadcrumb nav           |
| URL              | Final (post-redirect) normalized URL                           |

## Project structure

```
src/
  server.js         Express bootstrap + static frontend
  routes.js         REST API (create/list/status/cancel/download)
  jobManager.js     In-memory background job queue
  crawler.js        Playwright BFS crawler (concurrency, retries, block detection)
  classifier.js     Tier-1 rule-based product/listing classification
  extractor.js      JSON-LD + DOM field extraction
  llm.js            Tier-2 LLM classification+extraction (Groq/Anthropic, optional)
  excelExporter.js  exceljs workbook generation
  robots.js         robots.txt fetch + RFC 9309 matching
  urlUtils.js       URL normalization / dedupe / same-domain checks
  config.js         env-driven configuration
public/index.html   Single-page UI (no build step)
exports/            Generated .xlsx files (gitignored)
```

## Notes & limits

- Jobs are held in memory — restart clears history (Excel files remain in `exports/`).
- One crawl runs at a time; additional submissions queue up.
- `HARD_MAX_PAGES` (default 500) caps any user input.
- The crawler blocks images/fonts/media for speed; the DOM still fully renders.
