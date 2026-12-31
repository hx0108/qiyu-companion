'use strict';

// One dedicated connection per store. Never borrow the last pool slot for
// LISTEN: even a max=1 API pool must be able to commit the revocation.
function subscribe(store, invalidate) {
  const { Client } = require('pg');
  let stopped = false, connection, retry;
  const notify = id => Promise.resolve().then(() => invalidate(id)).catch(() => {
    console.error('[memory] REALTIME_INVALIDATION_FAILED');
  });
  const connect = async () => {
    if (stopped) return;
    store.memoryListenerReady = false;
    const client = new Client(store.pool.options);
    connection = client;
    let lost = false;
    const disconnect = () => {
      if (lost || stopped) return;
      lost = true;
      store.memoryListenerReady = false;
      notify();
      client.end().catch(() => {});
      retry = setTimeout(connect, 1000);
      retry.unref();
    };
    client.on('error', disconnect);
    client.once('end', disconnect);
    client.on('notification', ({channel,payload}) => {
      if (!stopped && channel === 'qiyu_memory_changed' && payload) notify(payload);
    });
    try {
      await client.connect();
      await client.query('LISTEN qiyu_memory_changed');
      if (!lost && !stopped) store.memoryListenerReady = true;
    } catch { disconnect(); }
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    store.memoryListenerReady = false;
    connection?.end().catch(() => console.error('[memory] LISTENER_CLOSE_FAILED'));
  };
}
module.exports = { subscribe };
