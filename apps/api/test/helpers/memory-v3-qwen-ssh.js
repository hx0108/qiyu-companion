'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const anchor = '澄海材料工程师面试';
const planned = `我准备${anchor}`;
const completed = `我拿到了${anchor}的录用通知`;
const question = `还记得我的${anchor}进展吗？`;
const upstream = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const model = 'qwen3.8-flash';

// This function is serialized and run inside the existing deployment worker.
// It opens no database connection and obtains credentials only from that worker.
async function serveSmoke({ expected, endpoint, model }, fetchImpl = fetch) {
  const { createInterface } = require('node:readline');
  const key = process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY;
  const base = process.env.QWEN_BASE_URL || process.env.DASHSCOPE_BASE_URL;
  const configuredModel = process.env.QWEN_MODEL;
  if (process.env.QIYU_LLM_PROVIDER !== 'qwen' || !key ||
      (base && endpoint !== base.replace(/\/$/u, '') + '/chat/completions') ||
      (configuredModel && configuredModel !== model)) throw new Error('QWEN_SMOKE_CONFIGURATION');
  const lines = createInterface({ input: process.stdin });
  const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
  write({ ready: true });
  let index = 0;
  try {
    for await (const line of lines) {
      if (line.length > 16000 || index >= expected.length) break;
      const { stage, body } = JSON.parse(line);
      const entry = expected[index];
      const last = body?.messages?.at(-1);
      if (stage !== entry.stage || body?.model !== model || body.stream !== Boolean(entry.stream) || last?.role !== 'user') break;
      if (index < 2) {
        const { current_message: text, recent_context: context } = JSON.parse(last.content);
        if (text !== entry.text || !Array.isArray(context) || context.some((item) => item.actor === 'USER' ? item.text !== expected[0].text
          : item.actor !== 'ASSISTANT')) break;
      } else if (index === 2) {
        const { assets, revision_pairs: revisions } = JSON.parse(last.content);
        if (!Array.isArray(assets) || assets.length !== 2 || !expected.slice(0, 2).every(({ text }) =>
          assets.some((asset) => asset.display_text === text)) || !Array.isArray(revisions) || revisions.length !== 0) break;
      } else if (last.content !== entry.text) break;
      index++;
      const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'error',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json',
          ...(entry.stream ? { accept: 'text/event-stream' } : {}) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(entry.timeoutMs) });
      if (entry.stream && response.ok) {
        if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) break;
        write({ status: response.status, stream: true });
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > 65536) throw new Error('QWEN_SMOKE_STREAM_LIMIT');
          write({ chunk: Buffer.from(chunk).toString('base64') });
        }
        write({ done: true });
        break;
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const code = payload?.error?.code ?? payload?.code;
        write({ status: response.status, payload: { code: typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,59}$/u.test(code) ? code : null } });
        break;
      }
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.length > 12000) break;
      const usage = payload.usage;
      const tokenCount = (count) => Number.isSafeInteger(count) && count >= 0 ? count : undefined;
      write({ status: response.status, payload: { id: 'qwen-smoke-via-ssh',
        model: typeof payload.model === 'string' && /^qwen[A-Za-z0-9_.-]{0,55}$/u.test(payload.model) ? payload.model : model,
        choices: [{ message: { content } }], usage: { prompt_tokens: tokenCount(usage?.prompt_tokens), completion_tokens: tokenCount(usage?.completion_tokens) } } });
      if (index === expected.length) break;
    }
  } finally {
    lines.close();
    process.stdin.pause();
  }
}

const config = { endpoint: upstream, model, expected: [
  { stage: 'extract-planned', text: planned, timeoutMs: 4500 },
  { stage: 'extract-completed', text: completed, timeoutMs: 4500 },
  { stage: 'consolidate', timeoutMs: 11500 },
  { stage: 'reply', text: question, timeoutMs: 19000 }
] };

function startSsh(script) {
  return spawn('ssh', [
  '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'ai-repair',
  "sudo -n docker exec -i qiyu-beta-worker node -e 'eval(Buffer.from(\"" + Buffer.from(script).toString('base64') + "\",\"base64\").toString())'"
  ], { stdio: ['pipe', 'pipe', 'ignore'] });
}

function openQwenSmokeBridge({ start = startSsh, streamReply = false } = {}) {
  const options = { ...config, expected: config.expected.map((entry) => entry.stage === 'reply' ? { ...entry, stream: streamReply } : entry) };
  const script = '(' + serveSmoke.toString() + ')(' + JSON.stringify(options) + ').catch(() => { process.exitCode = 1; });';
  const child = start(script);
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  let stopped = false;
  let pending = false;
  function close() {
    if (stopped) return;
    stopped = true;
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  child.once('error', close);
  child.once('close', close);
  child.stdin.on('error', close);
  async function read(signal) {
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    try {
      const { value, done } = await reader.next();
      signal.throwIfAborted();
      if (done) throw new Error('QWEN_SMOKE_SSH_CLOSED');
      return JSON.parse(value);
    } finally {
      signal.removeEventListener('abort', close);
    }
  }
  const ready = read(AbortSignal.timeout(10000)).then((message) => {
    if (message.ready !== true) throw new Error('QWEN_SMOKE_SSH_NOT_READY');
  });
  ready.catch(close);
  return { ready, close, async request(stage, url, options) {
    if (stopped || pending || url !== upstream || options.method !== 'POST') throw new Error('QWEN_SMOKE_SSH_REQUEST');
    pending = true;
    try {
      options.signal.throwIfAborted();
      child.stdin.write(JSON.stringify({ stage, body: JSON.parse(options.body) }) + '\n');
      const { status, payload, stream } = await read(options.signal);
      if (!stream) {
        pending = false;
        return Response.json(payload, { status });
      }
      return new Response(new ReadableStream({
        async pull(controller) {
          try {
            const frame = await read(options.signal);
            if (frame.done) {
              pending = false;
              controller.close();
            } else if (typeof frame.chunk === 'string' && frame.chunk.length) {
              controller.enqueue(Buffer.from(frame.chunk, 'base64'));
            } else throw new Error('QWEN_SMOKE_SSH_FRAME');
          } catch (error) {
            close();
            controller.error(error);
          }
        },
        cancel: close
      }), { status, headers: { 'content-type': 'text/event-stream' } });
    } catch (error) {
      close();
      throw error;
    }
  } };
}

module.exports = { openQwenSmokeBridge, serveSmoke, config, anchor, planned, completed, question };
