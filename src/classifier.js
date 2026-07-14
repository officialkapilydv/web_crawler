'use strict';

/**
 * Tier 1 (rule-based) product page classification.
 *
 * Input is the `pageData` snapshot collected in the browser (see crawler.js):
 *   { url, title, jsonLdRaw: string[], ogType, hasCartButton, priceTexts, bodyText, ... }
 *
 * Verdicts:
 *   'product'  — single product detail page (productJsonLd set when schema found)
 *   'listing'  — page presenting multiple products (ignore, but follow links)
 *   'other'    — confidently not a product page
 *   'unknown'  — heuristics inconclusive → Tier 2 (LLM) candidate
 */

/** Recursively collect every entity with @type Product (handles @graph, arrays, nesting). */
function collectProductEntities(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) {
    for (const item of node) collectProductEntities(item, out, depth + 1);
    return;
  }
  const types = [].concat(node['@type'] || []).map((t) => String(t).toLowerCase());
  if (types.includes('product') || types.includes('productmodel')) {
    out.push(node);
    return; // don't descend into a product's own nested models/variants
  }
  if (types.includes('itemlist') && Array.isArray(node.itemListElement)) {
    for (const item of node.itemListElement) {
      collectProductEntities(item.item || item, out, depth + 1);
    }
    return;
  }
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'hasPart']) {
    if (node[key]) collectProductEntities(node[key], out, depth + 1);
  }
}

function parseJsonLd(jsonLdRaw) {
  const products = [];
  let breadcrumb = null;
  for (const raw of jsonLdRaw || []) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue; // malformed JSON-LD is common; ignore
    }
    collectProductEntities(parsed, products);
    const nodes = Array.isArray(parsed) ? parsed : (parsed && parsed['@graph']) || [parsed];
    for (const n of [].concat(nodes)) {
      const types = [].concat((n && n['@type']) || []).map((t) => String(t).toLowerCase());
      if (types.includes('breadcrumblist')) breadcrumb = n;
    }
  }
  return { products, breadcrumb };
}

const PRICE_REGEX = /(?:[$€£₹¥]|USD|EUR|GBP|INR|AUD|CAD)\s?\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?|\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{1,2})?\s?(?:[$€£₹¥]|USD|EUR|GBP|INR)/i;

const LISTING_URL_HINTS = /\/(category|categories|collections?|shop|catalog|products?\/?$|search|tag|brand)s?(\/|\?|$)/i;

function classifyPage(pageData) {
  const { products, breadcrumb } = parseJsonLd(pageData.jsonLdRaw);

  // Strongest signal: JSON-LD Product schema
  if (products.length === 1) {
    return { verdict: 'product', confidence: 'high', reason: 'json-ld single Product', productJsonLd: products[0], breadcrumb };
  }
  if (products.length > 1) {
    return { verdict: 'listing', confidence: 'high', reason: `json-ld ${products.length} Products (listing)`, breadcrumb };
  }

  // Open Graph
  const og = (pageData.ogType || '').toLowerCase();
  if (og === 'product' || og.startsWith('product.') || og === 'og:product') {
    return { verdict: 'product', confidence: 'high', reason: 'og:type=product', productJsonLd: null, breadcrumb };
  }

  // Price + add-to-cart combination
  const hasPrice = (pageData.priceTexts || []).some((t) => PRICE_REGEX.test(t)) || PRICE_REGEX.test(pageData.visibleTextSample || '');
  if (pageData.hasCartButton && hasPrice) {
    // Many product tiles ⇒ listing, even with cart buttons (listing tiles often
    // have their own add-to-cart). Threshold sits above the typical size of a
    // "related products" carousel on a product detail page (~4-6 tiles).
    if (pageData.productTileCount >= 8) {
      return { verdict: 'listing', confidence: 'medium', reason: `${pageData.productTileCount} product tiles`, breadcrumb };
    }
    return { verdict: 'product', confidence: 'medium', reason: 'price + add-to-cart button', productJsonLd: null, breadcrumb };
  }

  // Listing signals: many product-looking tiles or a listing-ish URL with many prices
  if (pageData.productTileCount >= 6) {
    return { verdict: 'listing', confidence: 'medium', reason: `${pageData.productTileCount} product tiles`, breadcrumb };
  }
  if (LISTING_URL_HINTS.test(pageData.url) && (pageData.priceMatchCount || 0) >= 3) {
    return { verdict: 'listing', confidence: 'medium', reason: 'listing-style URL with many prices', breadcrumb };
  }

  // Confidently non-product: no commerce signals at all
  if (!pageData.hasCartButton && !hasPrice && (pageData.priceMatchCount || 0) === 0) {
    return { verdict: 'other', confidence: 'medium', reason: 'no commerce signals', breadcrumb };
  }

  return { verdict: 'unknown', confidence: 'low', reason: 'inconclusive heuristics', breadcrumb };
}

module.exports = { classifyPage, parseJsonLd, PRICE_REGEX };
