'use strict';

/**
 * In-memory job manager: jobs run one at a time in the background
 * (FIFO), each driving a Crawler and finishing with an Excel export.
 */

const crypto = require('crypto');
const path = require('path');
const { Crawler } = require('./crawler');
const { exportJob } = require('./excelExporter');
const { domainOf } = require('./urlUtils');

const MAX_LOG_LINES = 300;

class JobManager {
  constructor() {
    this.jobs = new Map(); // id -> job
    this.pending = [];
    this.running = false;
  }

  createJob(url, maxPages) {
    const id = crypto.randomBytes(5).toString('hex');
    const job = {
      id,
      url,
      domain: domainOf(url),
      maxPages,
      status: 'queued', // queued | running | completed | failed | cancelled
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      progress: { pagesCrawled: 0, productsFound: 0, queued: 0, skipped: 0, stats: {} },
      logs: [],
      file: null,       // absolute path of the xlsx
      fileName: null,
      skippedSite: false,
      reason: null,
      error: null,
      _crawler: null
    };
    this.jobs.set(id, job);
    this.pending.push(id);
    this._pump();
    return job;
  }

  cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'queued') {
      this.pending = this.pending.filter((p) => p !== id);
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      return true;
    }
    if (job.status === 'running' && job._crawler) {
      job._crawler.cancel();
      job.status = 'cancelling';
      return true;
    }
    return false;
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  listJobs() {
    return [...this.jobs.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((j) => this._publicView(j));
  }

  publicJob(id) {
    const job = this.jobs.get(id);
    return job ? this._publicView(job, true) : null;
  }

  _publicView(job, withLogs = false) {
    const view = {
      id: job.id,
      url: job.url,
      domain: job.domain,
      maxPages: job.maxPages,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      progress: job.progress,
      skippedSite: job.skippedSite,
      reason: job.reason,
      error: job.error,
      downloadUrl: job.file ? `/api/jobs/${job.id}/download` : null,
      fileName: job.fileName
    };
    // Live rate-limit state so the UI can explain long pauses instead of looking stuck
    if (job._crawler) {
      const remainingMs = Math.max(0, (job._crawler.backoffUntil || 0) - Date.now());
      view.rateLimit = {
        waiting: remainingMs > 0,
        resumeInSec: Math.ceil(remainingMs / 1000),
        throttled: Boolean(job._crawler.serialMode)
      };
    }
    if (withLogs) view.logs = job.logs.slice(-100);
    return view;
  }

  _log(job, message) {
    job.logs.push(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
    if (job.logs.length > MAX_LOG_LINES) job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
  }

  async _pump() {
    if (this.running) return;
    const id = this.pending.shift();
    if (!id) return;
    this.running = true;
    try {
      await this._runJob(this.jobs.get(id));
    } finally {
      this.running = false;
      setImmediate(() => this._pump());
    }
  }

  async _runJob(job) {
    if (!job || job.status !== 'queued') return;
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    this._log(job, `crawl started: ${job.url} (max ${job.maxPages} pages)`);

    const crawler = new Crawler(job.url, job.maxPages, {
      log: (msg) => this._log(job, msg),
      onProgress: (progress) => {
        job.progress = progress;
      }
    });
    job._crawler = crawler;

    try {
      const result = await crawler.run();
      job.skippedSite = result.skippedSite;
      job.reason = result.reason || null;

      const filePath = await exportJob({
        id: job.id,
        url: job.url,
        products: result.products,
        pagesCrawled: result.pagesCrawled,
        stats: result.stats,
        skippedSite: result.skippedSite,
        reason: result.reason
      });
      job.file = filePath;
      job.fileName = path.basename(filePath);
      job.status = crawler.cancelled ? 'cancelled' : 'completed';
      this._log(
        job,
        `finished: ${result.products.length} product(s) from ${result.pagesCrawled} page(s) → ${job.fileName}`
      );
    } catch (err) {
      job.status = 'failed';
      job.error = err.message;
      this._log(job, `FAILED: ${err.message}`);
    } finally {
      job.finishedAt = new Date().toISOString();
      job._crawler = null;
    }
  }
}

module.exports = new JobManager();
