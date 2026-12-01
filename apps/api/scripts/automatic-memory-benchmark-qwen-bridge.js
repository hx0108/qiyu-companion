'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { performance } = require('node:perf_hooks');

// The benchmark runs on a disposable local database. The remote process only
// borrows the existing provider configuration and never receives a database URL.
function createQwenBridge({ adapterSource, inputs, usesPerInput }) {
  const remote = `
    const { createRequire } = require('node:module');
    const { createInterface } = require('node:readline');
    const allowed = new Set(${JSON.stringify(inputs)});
    const counts = new Map();
    const reply = (body) => console.log(JSON.stringify(body));
    let extract;
    createInterface({ input: process.stdin }).on('line', async (line) => {
      let id;
      try {
        const message = JSON.parse(line);
        if (!extract && message.adapterSource) {
          const adapter = { exports: {} };
          const requireAdapter = createRequire('/app/apps/api/src/providers/qwen-adapter.js');
          new Function('require','module','exports',Buffer.from(message.adapterSource,'base64').toString('utf8'))(requireAdapter, adapter, adapter.exports);
          extract = adapter.exports.createQwenAutomaticMemoryExtractor();
          if (!extract) throw new Error('QWEN_NOT_CONFIGURED');
          reply({ ready: true });
          return;
        }
        const { text, context } = message;
        id = message.id;
        if (!extract || !Number.isInteger(id) || !allowed.has(text) || !Array.isArray(context) ||
            !context.every(({actor,text}) => actor === 'USER' ? allowed.has(text) : actor === 'ASSISTANT' && text === '好的。')) {
          throw new Error('UNEXPECTED_PROBE_INPUT');
        }
        const count = (counts.get(text) || 0) + 1;
        if (count > ${usesPerInput}) throw new Error('QWEN_PROBE_BUDGET_EXHAUSTED');
        counts.set(text, count);
        const started = performance.now();
        const result = await extract(text, context);
        reply({ id, result: { ...result, latencyMs: Math.round(performance.now() - started) } });
      } catch (error) {
        const code = typeof error.code === 'string' && /^QWEN_[A-Z_]+$/.test(error.code) ? error.code :
          error instanceof SyntaxError ? 'QWEN_INVALID_JSON' : 'QWEN_BENCHMARK_CALL_FAILED';
        reply({ id, code });
      }
    });
  `;
  const quoted = "'" + remote.replace(/'/g, "'\\''") + "'";
  const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'ai-repair',
    'sudo -n docker exec -i -w /app/apps/api qiyu-beta-worker node -e ' + quoted], { stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let next = 0;
  let stopped = false;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  // The first extraction may arrive after startup has already failed.
  ready.catch(() => {});
  const startup = setTimeout(() => close(), 10000);
  const lines = createInterface({ input: child.stdout });
  function close() {
    if (stopped) return;
    stopped = true;
    clearTimeout(startup);
    const error = new Error('QWEN_BENCHMARK_BRIDGE_CLOSED');
    readyReject(error);
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  child.once('error', close);
  child.once('close', close);
  child.stdin.once('error', close);
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { close(); return; }
    if (message.ready) { clearTimeout(startup); readyResolve(); return; }
    const request = pending.get(message.id);
    if (!request) { close(); return; }
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.code) request.reject(new Error(message.code));
    else request.resolve({ ...message.result, bridgeMs: Math.round(performance.now() - request.started) });
  });
  child.stdin.write(JSON.stringify({ adapterSource }) + '\n');
  return {
    ready,
    async extract({ text, context }) {
      await ready;
      if (stopped) throw new Error('QWEN_BENCHMARK_BRIDGE_CLOSED');
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('QWEN_BENCHMARK_BRIDGE_TIMEOUT'));
          close();
        }, 9000);
        pending.set(id, { resolve, reject, timer, started: performance.now() });
        child.stdin.write(JSON.stringify({ id, text, context }) + '\n');
      });
    },
    close
  };
}

module.exports = { createQwenBridge };
