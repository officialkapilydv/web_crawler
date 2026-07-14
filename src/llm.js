'use strict';

/**
 * Tier 2 classification + extraction via a configurable LLM provider.
 * Only invoked when Tier 1 heuristics are inconclusive AND LLM_ENABLED=true.
 * One call both classifies the page and extracts product fields as strict JSON.
 *
 * Providers:
 *   - groq       (default) — free tier, OpenAI-compatible API, called via fetch
 *   - anthropic  — Claude via the official @anthropic-ai/sdk
 */

const config = require('./config');

function isEnabled() {
  if (!config.llm.enabled) return false;
  if (config.llm.provider === 'groq') return Boolean(config.llm.groq.apiKey);
  if (config.llm.provider === 'anthropic') return Boolean(config.llm.anthropic.apiKey);
  return false;
}

function providerLabel() {
  return config.llm.provider === 'groq'
    ? `groq / ${config.llm.groq.model}`
    : `anthropic / ${config.llm.anthropic.model}`;
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    page_type: {
      type: 'string',
      enum: ['product', 'listing', 'other'],
      description:
        'product = a single product detail page; listing = a page presenting multiple products (category/search/collection); other = anything else'
    },
    product: {
      type: 'object',
      description: 'Extracted fields. Only meaningful when page_type is "product"; use empty strings/arrays when unknown.',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        sizes: { type: 'array', items: { type: 'string' } },
        colors: { type: 'array', items: { type: 'string' } },
        price: { type: 'string', description: 'Price with currency, e.g. "49.99 USD". Empty if not found.' },
        category: { type: 'string' }
      },
      required: ['title', 'description', 'sizes', 'colors', 'price', 'category'],
      additionalProperties: false
    }
  },
  required: ['page_type', 'product'],
  additionalProperties: false
};

const SYSTEM_PROMPT = `You classify web pages for an e-commerce crawler and extract product data.

Given the URL and cleaned text content of a page, decide whether it is:
- "product": a detail page for ONE specific product (has a name, usually a price, description, buy/add-to-cart affordance)
- "listing": a page whose main purpose is presenting MULTIPLE products (category, collection, search results)
- "other": informational, blog, policy, account, homepage, etc.

If and only if it is a product page, extract the product's title, description, available sizes, available colours, price (include currency), and category (from breadcrumbs or context). Use empty strings/arrays for anything not present — never invent values.`;

// Groq's json_object mode guarantees JSON but not our schema, so the schema is
// stated in the prompt and the result is normalized defensively afterwards.
const GROQ_JSON_INSTRUCTIONS = `

Respond with ONLY a JSON object matching exactly this schema (no markdown, no extra keys):
${JSON.stringify(RESPONSE_SCHEMA, null, 2)}`;

function normalizeResult(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pageType = ['product', 'listing', 'other'].includes(raw.page_type) ? raw.page_type : null;
  if (!pageType) return null;
  const p = raw.product && typeof raw.product === 'object' ? raw.product : {};
  const asStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
  const asArr = (v) => (Array.isArray(v) ? v.map(asStr).filter(Boolean) : asStr(v) ? [asStr(v)] : []);
  return {
    page_type: pageType,
    product: {
      title: asStr(p.title),
      description: asStr(p.description),
      sizes: asArr(p.sizes),
      colors: asArr(p.colors),
      price: asStr(p.price),
      category: asStr(p.category)
    }
  };
}

// ── Groq (OpenAI-compatible, via fetch — no SDK needed) ─────────────────────

async function callGroq(userContent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.llm.groq.apiKey}`,
        'Content-Type': 'application/json'
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: config.llm.groq.model,
        temperature: 0,
        max_tokens: 2048,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT + GROQ_JSON_INSTRUCTIONS },
          { role: 'user', content: userContent }
        ]
      })
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`Groq HTTP ${res.status}: ${body}`);
    }
    const data = await res.json();
    const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) throw new Error('Groq returned an empty response');
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

// ── Anthropic (official SDK, structured outputs enforce the schema) ─────────

let anthropicClient = null;

async function callAnthropic(userContent) {
  if (!anthropicClient) {
    const Anthropic = require('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({ apiKey: config.llm.anthropic.apiKey });
  }
  const response = await anthropicClient.messages.create({
    model: config.llm.anthropic.model,
    max_tokens: 2048,
    system: SYSTEM_PROMPT,
    output_config: { format: { type: 'json_schema', schema: RESPONSE_SCHEMA } },
    messages: [{ role: 'user', content: userContent }]
  });
  if (response.stop_reason === 'refusal') throw new Error('model refused the request');
  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock) throw new Error('no text block in response');
  return JSON.parse(textBlock.text);
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * @returns {Promise<{page_type: string, product: object}|null>} null on failure
 */
async function classifyAndExtract({ url, textContent }, log = () => {}) {
  const content = (textContent || '').slice(0, config.llm.maxInputChars);
  const userContent = `URL: ${url}\n\nPAGE TEXT (truncated):\n${content}`;
  try {
    const raw = config.llm.provider === 'groq' ? await callGroq(userContent) : await callAnthropic(userContent);
    const result = normalizeResult(raw);
    if (!result) log(`LLM returned unusable JSON for ${url}`);
    return result;
  } catch (err) {
    log(`LLM classification failed for ${url}: ${err.message}`);
    return null;
  }
}

module.exports = { classifyAndExtract, isEnabled, providerLabel };
