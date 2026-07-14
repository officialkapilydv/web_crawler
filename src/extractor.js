'use strict';

/**
 * Product field extraction. Preference order:
 *   1. JSON-LD Product schema (when the classifier found one)
 *   2. DOM/meta fallbacks collected by the crawler (pageData.dom*)
 *   3. "N/A" for anything still missing (LLM fallback happens in crawler.js)
 */

const NA = 'N/A';

function text(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ');
  if (typeof value === 'object') return text(value.name || value['@value'] || '');
  return '';
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function formatPrice(amount, currency) {
  const amt = text(amount);
  if (!amt) return '';
  const cur = text(currency);
  return cur ? `${amt} ${cur}` : amt;
}

/** Pull price / sizes / colours out of JSON-LD offers + variant models. */
function fromOffers(product) {
  const offers = [].concat(product.offers || []);
  let price = '';
  const sizes = new Set();
  const colors = new Set();

  for (const offer of offers) {
    if (!offer || typeof offer !== 'object') continue;
    const types = [].concat(offer['@type'] || []).map((t) => String(t).toLowerCase());

    if (types.includes('aggregateoffer')) {
      const low = text(offer.lowPrice);
      const high = text(offer.highPrice);
      if (low && high && low !== high) price = price || formatPrice(`${low} - ${high}`, offer.priceCurrency);
      else if (low) price = price || formatPrice(low, offer.priceCurrency);
      for (const sub of [].concat(offer.offers || [])) {
        if (sub && typeof sub === 'object') {
          if (!price && sub.price) price = formatPrice(sub.price, sub.priceCurrency || offer.priceCurrency);
          collectVariantAttrs(sub.itemOffered, sizes, colors);
        }
      }
    } else {
      if (!price && (offer.price || offer.priceSpecification)) {
        const spec = offer.priceSpecification;
        price = offer.price
          ? formatPrice(offer.price, offer.priceCurrency)
          : formatPrice(spec && spec.price, spec && spec.priceCurrency);
      }
      collectVariantAttrs(offer.itemOffered, sizes, colors);
    }
  }
  return { price, sizes, colors };
}

function collectVariantAttrs(item, sizes, colors) {
  if (!item || typeof item !== 'object') return;
  for (const variant of [].concat(item)) {
    if (variant.size) sizes.add(text(variant.size));
    if (variant.color) colors.add(text(variant.color));
  }
}

function extractFromJsonLd(product) {
  const { price, sizes, colors } = fromOffers(product);

  if (product.size) [].concat(product.size).forEach((s) => sizes.add(text(s)));
  if (product.color) [].concat(product.color).forEach((c) => colors.add(text(c)));

  // hasVariant / model → variant sizes & colours
  for (const variant of [].concat(product.hasVariant || product.model || [])) {
    if (variant && typeof variant === 'object') {
      if (variant.size) sizes.add(text(variant.size));
      if (variant.color) colors.add(text(variant.color));
    }
  }

  // additionalProperty PropertyValues sometimes carry size/colour
  for (const prop of [].concat(product.additionalProperty || [])) {
    if (!prop || typeof prop !== 'object') continue;
    const name = text(prop.name).toLowerCase();
    if (name.includes('size')) sizes.add(text(prop.value));
    if (name.includes('color') || name.includes('colour')) colors.add(text(prop.value));
  }

  return {
    title: decodeEntities(text(product.name)),
    description: decodeEntities(text(product.description)),
    price,
    category: decodeEntities(text(product.category)),
    sizes: [...sizes].filter(Boolean),
    colors: [...colors].filter(Boolean)
  };
}

function categoryFromBreadcrumb(breadcrumb) {
  if (!breadcrumb || !Array.isArray(breadcrumb.itemListElement)) return '';
  const names = breadcrumb.itemListElement
    .slice()
    .sort((a, b) => (a.position || 0) - (b.position || 0))
    .map((el) => text((el.item && el.item.name) || el.name))
    .filter(Boolean);
  if (names.length > 2) return names.slice(1, -1).join(' > '); // drop Home and product itself
  if (names.length === 2) return names[0];
  return names.join(' > ');
}

/**
 * Build the final product record for a page classified as a product.
 * @param {object} pageData    browser snapshot (has dom* fallback fields)
 * @param {object|null} productJsonLd  Product entity from JSON-LD, if any
 * @param {object|null} breadcrumb     BreadcrumbList from JSON-LD, if any
 */
function extractProduct(pageData, productJsonLd, breadcrumb) {
  const ld = productJsonLd ? extractFromJsonLd(productJsonLd) : { sizes: [], colors: [] };
  const dom = pageData.dom || {};

  const sizes = ld.sizes.length ? ld.sizes : dom.sizes || [];
  const colors = ld.colors.length ? ld.colors : dom.colors || [];

  return {
    title: ld.title || dom.title || decodeEntities(pageData.title || '') || NA,
    description: (ld.description || dom.description || '').slice(0, 2000) || NA,
    sizes: sizes.length ? [...new Set(sizes.map((s) => String(s).trim()).filter(Boolean))].join(', ') : NA,
    colors: colors.length ? [...new Set(colors.map((c) => String(c).trim()).filter(Boolean))].join(', ') : NA,
    price: ld.price || dom.price || NA,
    category: ld.category || categoryFromBreadcrumb(breadcrumb) || dom.category || NA,
    url: pageData.url,
    source: productJsonLd ? 'json-ld' : 'dom-heuristics'
  };
}

module.exports = { extractProduct, extractFromJsonLd, NA };
