'use strict';

/**
 * Minimal robots.txt support: fetches and parses the rules that apply to us
 * (specific user-agent group if matched, otherwise the `*` group) and answers
 * isAllowed(url) using longest-match precedence between Allow/Disallow,
 * per the de-facto standard (RFC 9309).
 */

const { userAgent } = require('./config');

const BOT_TOKEN = 'productcrawlerbot';

function parseRobots(text) {
  const groups = []; // { agents: [..], rules: [{type, path}] }
  let current = null;
  let lastLineWasAgent = false;

  for (let line of text.split(/\r?\n/)) {
    const hashIdx = line.indexOf('#');
    if (hashIdx !== -1) line = line.slice(0, hashIdx);
    line = line.trim();
    if (!line) continue;

    const sep = line.indexOf(':');
    if (sep === -1) continue;
    const field = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();

    if (field === 'user-agent') {
      if (!lastLineWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastLineWasAgent = true;
    } else if (field === 'disallow' || field === 'allow') {
      if (current) current.rules.push({ type: field, path: value });
      lastLineWasAgent = false;
    } else {
      lastLineWasAgent = false;
    }
  }
  return groups;
}

function selectGroup(groups) {
  // Prefer a group naming our bot, else the wildcard group.
  let wildcard = null;
  for (const g of groups) {
    for (const agent of g.agents) {
      if (agent !== '*' && BOT_TOKEN.includes(agent)) return g;
      if (agent === '*' && !wildcard) wildcard = g;
    }
  }
  return wildcard;
}

/** Convert a robots path pattern ($ anchor, * wildcard) into a RegExp. */
function patternToRegex(pattern) {
  let anchored = false;
  if (pattern.endsWith('$')) {
    anchored = true;
    pattern = pattern.slice(0, -1);
  }
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp('^' + escaped + (anchored ? '$' : ''));
}

class RobotsPolicy {
  constructor(rules, fetched) {
    this.rules = rules; // [{type, path, regex}]
    this.fetched = fetched;
  }

  isAllowed(url) {
    if (!this.rules || this.rules.length === 0) return true;
    let target;
    try {
      const u = new URL(url);
      target = u.pathname + u.search;
    } catch {
      return true;
    }
    let bestMatch = null; // longest pattern wins; Allow beats Disallow on ties
    for (const rule of this.rules) {
      if (rule.path === '') continue; // empty Disallow = allow everything
      if (rule.regex.test(target)) {
        if (
          !bestMatch ||
          rule.path.length > bestMatch.path.length ||
          (rule.path.length === bestMatch.path.length && rule.type === 'allow')
        ) {
          bestMatch = rule;
        }
      }
    }
    return !bestMatch || bestMatch.type === 'allow';
  }
}

async function loadRobots(siteUrl, log = () => {}) {
  let robotsUrl;
  try {
    const u = new URL(siteUrl);
    robotsUrl = `${u.protocol}//${u.host}/robots.txt`;
  } catch {
    return new RobotsPolicy([], false);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(robotsUrl, {
      headers: { 'User-Agent': userAgent },
      signal: controller.signal,
      redirect: 'follow'
    });
    clearTimeout(timer);

    if (!res.ok) {
      // 4xx (incl. 403/404) → treat as no restrictions; 5xx → be conservative but don't block the whole job
      log(`robots.txt returned HTTP ${res.status} — proceeding without restrictions`);
      return new RobotsPolicy([], true);
    }
    const text = await res.text();
    const group = selectGroup(parseRobots(text));
    const rules = (group ? group.rules : []).map((r) => ({ ...r, regex: patternToRegex(r.path) }));
    log(`robots.txt loaded (${rules.length} rule(s) apply to this crawler)`);
    return new RobotsPolicy(rules, true);
  } catch (err) {
    log(`robots.txt could not be fetched (${err.message}) — proceeding without restrictions`);
    return new RobotsPolicy([], false);
  }
}

module.exports = { loadRobots, RobotsPolicy, parseRobots, selectGroup };
