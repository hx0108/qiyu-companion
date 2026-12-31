'use strict';
// Read-only local preflight: reports key names/counts, never values.
const fs = require('node:fs');
const path = require('node:path');
const file = path.resolve(__dirname, '../../../.env');
try {
 const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
 const counts = new Map();
 for (const line of lines) {
  const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
  if (match) counts.set(match[1], (counts.get(match[1]) || 0) + 1);
 }
 const duplicates = [...counts].filter(([, count]) => count > 1).map(([key, count]) => ({ key, count }));
 process.stdout.write(JSON.stringify({ file: '.env', duplicates }, null, 2) + '\n');
 if (duplicates.length) process.exitCode = 1;
} catch (error) {
 process.stderr.write(error.code === 'ENOENT' ? 'ENV_FILE_NOT_FOUND\n' : 'ENV_FILE_READ_FAILED\n');
 process.exitCode = 1;
}
