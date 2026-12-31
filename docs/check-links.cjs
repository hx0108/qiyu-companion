'use strict';

// Use Git's exact spelling, including on case-insensitive checkouts.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const posix = path.posix;

function linkChecker(indexed) {
  const folders = new Set();
  for (const file of indexed) {
    for (let parent = posix.dirname(file); parent !== '.'; parent = posix.dirname(parent)) {
      folders.add(parent);
    }
  }
  const errors = [];
  let count = 0;
  function scan(file, text) {
    const targets = /\]\(([^\s)]+)(?:\s+"[^"]*")?\)|<(?:img|a)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi;
    for (const [, markdown, html] of text.matchAll(targets)) {
      const url = markdown || html;
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) continue;
      const raw = decodeURIComponent(url.split(/[?#]/, 1)[0]);
      const target = posix.join(posix.dirname(file), raw).replace(/\/$/, '');
      count++;
      if (!indexed.has(target) && !folders.has(target)) {
        errors.push({ file, rule: 'missing-published-link', target });
      }
    }
  }
  return { scan, errors, get count() { return count; } };
}

module.exports = { linkChecker };

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  const files = new Set(paths.split('\0').filter(Boolean));
  const check = linkChecker(files);
  const pages = [...files].filter(file => file.endsWith('.md'));
  for (const file of pages) check.scan(file, fs.readFileSync(path.join(root, file), 'utf8'));
  console.log(JSON.stringify({ pages: pages.length, links: check.count, errors: check.errors }, null, 2));
  if (!check.count || check.errors.length) process.exitCode = 1;
}
