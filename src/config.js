require('dotenv').config();

const path = require('path');

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),

  // Crawler politeness / limits
  defaultMaxPages: parseInt(process.env.DEFAULT_MAX_PAGES || '50', 10),
  hardMaxPages: parseInt(process.env.HARD_MAX_PAGES || '500', 10),
  concurrency: parseInt(process.env.CRAWL_CONCURRENCY || '3', 10),
  requestDelayMs: parseInt(process.env.REQUEST_DELAY_MS || '500', 10),
  pageTimeoutMs: parseInt(process.env.PAGE_TIMEOUT_MS || '30000', 10),
  navigationRetries: 1,

  // Tier 2 LLM classification/extraction (optional)
  llm: {
    enabled: (process.env.LLM_ENABLED || 'false').toLowerCase() === 'true',
    provider: (process.env.LLM_PROVIDER || 'groq').toLowerCase(), // 'groq' | 'anthropic'
    maxInputChars: parseInt(process.env.LLM_MAX_INPUT_CHARS || '12000', 10),
    maxCallsPerJob: parseInt(process.env.LLM_MAX_CALLS_PER_JOB || '30', 10),
    groq: {
      apiKey: process.env.GROQ_API_KEY || '',
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'
    },
    anthropic: {
      apiKey: process.env.ANTHROPIC_API_KEY || '',
      model: process.env.ANTHROPIC_MODEL || 'claude-opus-4-8'
    }
  },

  exportsDir: path.join(__dirname, '..', 'exports'),
  userAgent:
    process.env.CRAWLER_USER_AGENT ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ProductCrawlerBot/1.0'
};
