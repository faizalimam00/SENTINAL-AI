// Server-side Node.js 20+ only. Never distribute an ingest key to browsers.
export class Sentinel {
  #key;
  #url;
  #timeout;
  constructor(origin, key, timeoutMs = 5000) {
    const url = new URL(origin);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!local && url.protocol !== 'https:') || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || !key) {
      throw new Error('Supply an HTTPS server origin or local HTTP and a nonempty key');
    }
    this.#url = new URL('/api/ingest', url);
    this.#key = key;
    this.#timeout = timeoutMs;
  }

  async send(events) {
    const response = await fetch(this.#url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + this.#key,
        'X-Sentinel': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({events}),
      signal: AbortSignal.timeout(this.#timeout),
    });
    if (!response.ok) throw new Error('Ingest failed with HTTP ' + response.status);
    return response.json();
  }

  log(service, message, {level = 'info', latency = 0, trace_id, span_id, parent_id, cpu, memory} = {}) {
    return this.send([{service, message, level, latency, trace_id, span_id, parent_id, cpu, memory}]);
  }
}
