'use strict';

// Query params that identify tracking/session noise, not distinct resources.
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'gclid', 'gclsrc', 'dclid', 'fbclid', 'msclkid', 'twclid', 'igshid',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'hsa_acc', 'hsa_cam',
  'ref', 'ref_', 'referrer', 'source', 'affiliate', 'aff_id',
  'sessionid', 'session_id', 'sid', 'phpsessid',
  '_ga', '_gl', 'yclid', 'zanpid', 'srsltid'
]);

/**
 * Normalize a URL for deduplication:
 *  - lowercase scheme/host, drop default ports
 *  - strip fragments (#...)
 *  - strip tracking query params, sort the rest for stable comparison
 *  - collapse trailing slash on paths (except root)
 * Returns null for invalid/non-http URLs.
 */
function normalizeUrl(rawUrl, baseUrl) {
  let u;
  try {
    u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
    u.port = '';
  }

  const kept = [];
  for (const [key, value] of u.searchParams.entries()) {
    if (!TRACKING_PARAMS.has(key.toLowerCase())) kept.push([key, value]);
  }
  kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  u.search = '';
  for (const [key, value] of kept) u.searchParams.append(key, value);

  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  }
  return u.toString();
}

/** Registrable-host comparison: treats www.example.com and example.com as the same site. */
function stripWww(hostname) {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function isSameDomain(urlA, urlB) {
  try {
    return stripWww(new URL(urlA).hostname) === stripWww(new URL(urlB).hostname);
  } catch {
    return false;
  }
}

/** Domain label used for the Excel sheet name / display. */
function domainOf(url) {
  try {
    return stripWww(new URL(url).hostname);
  } catch {
    return 'unknown';
  }
}

// File extensions that are never HTML pages worth crawling.
const SKIP_EXTENSIONS = /\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|mjs|json|xml|rss|atom|pdf|zip|gz|tar|rar|7z|mp3|mp4|avi|mov|webm|woff2?|ttf|eot|otf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|apk|dmg|exe)(\?|$)/i;

function isCrawlableUrl(url) {
  if (!url) return false;
  if (SKIP_EXTENSIONS.test(url)) return false;
  const lower = url.toLowerCase();
  if (lower.startsWith('mailto:') || lower.startsWith('tel:') || lower.startsWith('javascript:')) return false;
  return true;
}

module.exports = { normalizeUrl, isSameDomain, domainOf, isCrawlableUrl, stripWww };
