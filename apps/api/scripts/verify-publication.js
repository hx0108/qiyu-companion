'use strict';

// Read-only release check. Reports paths/rule names, never matched secret values.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../..');
function git(args, encoding = 'utf8', input) {
  const r = spawnSync('git', args, { cwd: root, encoding, input, maxBuffer: 160 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) throw new Error('Cannot read Git index');
  return r.stdout;
}
const files = git(['-c','core.quotepath=false','diff','--cached','--name-only','--diff-filter=ACMR','-z']).split('\0').filter(Boolean);
assert.ok(files.length, 'No staged files to verify');
// One batch avoids hundreds of expensive Git process launches on Windows.
const batch = git(['cat-file','--batch'], null, files.map(file => ':' + file).join('\n') + '\n');
const blobs = new Map();
let cursor = 0;
for (const file of files) {
  const end = batch.indexOf(10, cursor);
  const header = batch.subarray(cursor, end).toString('utf8').split(' ');
  assert.equal(header[1], 'blob', 'Missing staged blob: ' + file);
  const length = Number(header[2]);
  blobs.set(file, batch.subarray(end + 1, end + 1 + length));
  cursor = end + 2 + length;
}
const indexBytes = file => blobs.get(file) || git(['show', ':' + file], null);
const indexed = new Set(git(['ls-files','-z']).split('\0').filter(Boolean));
const errors = [];
const secrets = [];
for (const file of ['.env', 'deploy/.env', 'infra/postgres/.env']) {
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute)) continue;
  for (const line of fs.readFileSync(absolute, 'utf8').split(/\r?\n/)) {
    const item = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!item || !/(?:SECRET|KEY|TOKENS?|PASSWORD|DATABASE_URL)/.test(item[1])) continue;
    const value = item[2].replace(/^['"]|['"]$/g, '');
    if (value.length >= 16 && !/replace|example|your[-_ ]|placeholder/i.test(value)) secrets.push({ name: item[1], value });
  }
}
const { linkChecker } = require('../../../docs/check-links.cjs');
const check = linkChecker(indexed);
for (const file of files) {
  if (/(^|\/)\.env(?:\.|$)/.test(file) && !file.endsWith('.example')) errors.push({ file, rule: 'private-env-file' });
  if (/^(output|tmp|node_modules)\//.test(file) || /\.(zip|dump|bak|log)$/.test(file)) errors.push({ file, rule: 'private-runtime-or-backup' });
  const bytes = indexBytes(file);
  if (bytes.length > 95 * 1024 * 1024) errors.push({ file, rule: 'oversize-git-blob' });
  if (!/\.(?:md|js|cjs|mjs|json|css|html|ya?ml|sql|example)$/.test(file)) continue;
  const text = bytes.toString('utf8');
  for (const secret of secrets) if (text.includes(secret.value)) errors.push({ file, rule: 'local-secret-value', key_name: secret.name });
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text) || /\bAKID[A-Za-z0-9]{28,}\b/.test(text) || /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/.test(text)) errors.push({ file, rule: 'credential-pattern' });
  if (file.endsWith('.md')) check.scan(file, text);
}
errors.push(...check.errors);

const readManifest = name => JSON.parse(indexBytes('docs/screenshots/' + name).toString('utf8'));
const manifest = readManifest('manifest.json');
const gallery = readManifest('gallery.json');
assert.equal(manifest.images.length, 15);
assert.equal(gallery.images.length, 27);
const captures = [...manifest.images, ...gallery.images];
assert.equal(new Set(captures.map(item => item.file)).size, captures.length);
for (const item of captures) {
  const file = 'docs/screenshots/' + item.file;
  if (createHash('sha256').update(indexBytes(file)).digest('hex') !== item.sha256) errors.push({ file, rule: 'screenshot-hash-mismatch' });
}
// The 15 archived images belong to the Oct 22 invitation preview. Verify the
// source bytes from that commit, restoring the two CRLF inputs used at capture.
const revision = '5add034e01e45b5ada5a54e664a819ed60d9c702';
const crlf = new Set(['apps/web/index.html', 'apps/web/app.js']);
assert.equal(Object.keys(manifest.sources).length, 4);
for (const [file, expected] of Object.entries(manifest.sources)) {
  const blob = git(['cat-file', 'blob', revision + ':' + file], null);
  const source = crlf.has(file) ? blob.toString('utf8').replace(/\r?\n/g, '\r\n') : blob;
  if (createHash('sha256').update(source).digest('hex') !== expected) errors.push({ file, rule: 'screenshot-source-changed' });
}
console.log(JSON.stringify({ staged_files: files.length, local_links_checked: check.count, screenshots: captures.length, findings: errors }, null, 2));
if (errors.length) process.exitCode = 1;
