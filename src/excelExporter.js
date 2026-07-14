'use strict';

const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const config = require('./config');
const { domainOf } = require('./urlUtils');

/** Excel sheet names: ≤31 chars, none of : \ / ? * [ ] */
function sheetNameFor(domain) {
  const clean = domain.replace(/[:\\/?*[\]]/g, '_');
  return clean.slice(0, 31) || 'site';
}

const COLUMNS = [
  { header: 'Title', key: 'title', width: 40 },
  { header: 'Description', key: 'description', width: 60 },
  { header: 'Sizes', key: 'sizes', width: 20 },
  { header: 'Colours', key: 'colors', width: 20 },
  { header: 'Price', key: 'price', width: 15 },
  { header: 'Product Category', key: 'category', width: 25 },
  { header: 'URL', key: 'url', width: 60 }
];

/**
 * Write one workbook for a finished job. One data sheet per website
 * (a job crawls a single site → one sheet named after its domain),
 * plus a Summary sheet with crawl stats.
 *
 * @param {object} job   { id, url, products, pagesCrawled, stats, skippedSite, reason }
 * @returns {Promise<string>} absolute path of the written .xlsx
 */
async function exportJob(job) {
  fs.mkdirSync(config.exportsDir, { recursive: true });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Product Crawler';
  workbook.created = new Date();

  const domain = domainOf(job.url);
  const sheet = workbook.addWorksheet(sheetNameFor(domain));
  sheet.columns = COLUMNS;

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
  headerRow.alignment = { vertical: 'middle' };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: 'G1' };

  const products = job.products || [];
  for (const product of products) {
    const row = sheet.addRow({
      title: product.title,
      description: product.description,
      sizes: product.sizes,
      colors: product.colors,
      price: product.price,
      category: product.category,
      url: product.url
    });
    row.getCell('url').value = { text: product.url, hyperlink: product.url };
    row.getCell('url').font = { color: { argb: 'FF0563C1' }, underline: true };
    row.alignment = { vertical: 'top', wrapText: true };
  }

  if (products.length === 0) {
    const note = job.skippedSite
      ? `Site skipped: ${job.reason || 'crawling not permitted'}`
      : `No product pages found. Pages crawled: ${job.pagesCrawled || 0}.`;
    const row = sheet.addRow({ title: note });
    sheet.mergeCells(`A${row.number}:G${row.number}`);
    row.font = { italic: true, color: { argb: 'FF888888' } };
  }

  const summary = workbook.addWorksheet('Summary');
  summary.columns = [
    { header: 'Metric', key: 'metric', width: 30 },
    { header: 'Value', key: 'value', width: 60 }
  ];
  summary.getRow(1).font = { bold: true };
  const stats = job.stats || {};
  summary.addRows([
    { metric: 'Website', value: domain },
    { metric: 'Start URL', value: job.url },
    { metric: 'Crawled at', value: new Date().toISOString() },
    { metric: 'Pages crawled', value: job.pagesCrawled || 0 },
    { metric: 'Products found', value: products.length },
    { metric: 'Listing pages (links followed, not extracted)', value: stats.listing || 0 },
    { metric: 'Non-product pages', value: (stats.other || 0) + (stats.unknown || 0) },
    { metric: 'Blocked/challenged pages skipped', value: stats.blocked || 0 },
    { metric: 'Page errors', value: stats.errors || 0 },
    { metric: 'Site skipped entirely', value: job.skippedSite ? `Yes — ${job.reason}` : 'No' }
  ]);

  const fileName = `products_${sheetNameFor(domain).replace(/\./g, '-')}_${job.id}.xlsx`;
  const filePath = path.join(config.exportsDir, fileName);
  await workbook.xlsx.writeFile(filePath);
  return filePath;
}

module.exports = { exportJob };
