'use strict';

const express = require('express');
const jobManager = require('./jobManager');
const config = require('./config');

const router = express.Router();

/** Create a crawl job. Body: { url, maxPages? } */
router.post('/jobs', (req, res) => {
  let { url, maxPages } = req.body || {};

  if (typeof url !== 'string' || !url.trim()) {
    return res.status(400).json({ error: 'A website URL is required.' });
  }
  url = url.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return res.status(400).json({ error: `Invalid URL: ${url}` });
  }
  if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') {
    return res.status(400).json({ error: `"${parsed.hostname}" does not look like a valid host.` });
  }

  let pages = parseInt(maxPages, 10);
  if (!Number.isFinite(pages) || pages < 1) pages = config.defaultMaxPages;
  pages = Math.min(pages, config.hardMaxPages);

  const job = jobManager.createJob(parsed.toString(), pages);
  res.status(202).json(jobManager.publicJob(job.id));
});

/** Job history (newest first). */
router.get('/jobs', (_req, res) => {
  res.json(jobManager.listJobs());
});

/** Single job status + recent logs (for polling). */
router.get('/jobs/:id', (req, res) => {
  const job = jobManager.publicJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

/** Cancel a queued/running job. */
router.post('/jobs/:id/cancel', (req, res) => {
  const ok = jobManager.cancelJob(req.params.id);
  if (!ok) return res.status(409).json({ error: 'Job cannot be cancelled (not found or already finished).' });
  res.json(jobManager.publicJob(req.params.id));
});

/** Download the generated Excel file. */
router.get('/jobs/:id/download', (req, res) => {
  const job = jobManager.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (!job.file) return res.status(409).json({ error: 'No export available for this job yet.' });
  res.download(job.file, job.fileName);
});

module.exports = router;
