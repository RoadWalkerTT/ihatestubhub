import { Agent, request } from "node:http";
import { performance } from "node:perf_hooks";

// Only bounded operation names and aggregates leave this process. Never include
// URLs, response bodies, session tokens, charge references or ticket data.
export function summary(samples) {
  // Spreading a long run into Math.min/max can exceed the engine's argument limit.
  let first = Infinity;
  let last = -Infinity;
  const sorted = [];
  for (const { ms, end } of samples) {
    first = Math.min(first, end - ms);
    last = Math.max(last, end);
    sorted.push(ms);
  }
  sorted.sort((a, b) => a - b);
  const duration = last - first;
  const percentile = p => Math.ceil(sorted[Math.ceil(sorted.length * p) - 1]);
  return {
    count: samples.length, seconds: +(duration / 1000).toFixed(3),
    perSecond: +(samples.length * 1000 / Math.max(1, duration)).toFixed(1),
    p50: percentile(0.5), p95: percentile(0.95), max: percentile(1)
  };
}

export class Metrics {
  agent = new Agent({ keepAlive: true, timeout: 5000 });
  groups = new Map();
  waves = [];
  record(name, status, expected, start, reused = false) {
    if (!name && expected) return;
    const result = !expected ? "error" : status < 300 ? "ok" : "expected";
    const key = (name ?? "setup") + " " + result + " " + status;
    if (!this.groups.has(key)) this.groups.set(key, []);
    const end = performance.now();
    this.groups.get(key).push({ end, ms: end - start, reused });
  }
  report() {
    const rows = [...this.groups].map(([key, samples]) => {
      const [operation, result, status] = key.split(" ");
      return { operation, result, status: Number(status), reused: samples.filter(s => s.reused).length, ...summary(samples) };
    });
    const successful = rows.filter(r => r.result === "ok" && r.operation !== "homepage" &&
      !r.operation.startsWith("registry."));
    const targetP95 = 500;
    const aboveTarget = [...new Set(successful.filter(r => r.p95 >= targetP95).map(r => r.operation))];
    return {
      waves: this.waves, requests: rows,
      api: { targetP95, aboveTarget },
      unexpected: rows.filter(r => r.result === "error").reduce((n, r) => n + r.count, 0)
    };
  }
  async burst(name, workers, work) {
    const start = performance.now();
    const results = await Promise.allSettled(Array.from({ length: workers }, async (_, i) => work(i)));
    const elapsed = performance.now() - start;
    const failures = results.filter(row => row.status === "rejected");
    this.waves.push({
      name, workers, failed: failures.length, seconds: +(elapsed / 1000).toFixed(3),
      perSecond: +((workers - failures.length) * 1000 / Math.max(1, elapsed)).toFixed(1)
    });
    if (failures.length) throw failures[0].reason;
    return results.map(row => row.value);
  }
}

export class TrialError extends Error {}

// The only destinations are the loopback web processes created by this run.
// Use the actual Host header for registry lookup and never follow redirects.
export function visit(port, host, path, { token, headers, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, path, agent, method: body === undefined ? "GET" : "POST",
      headers: {
        ...headers, host, ...(token && { authorization: "Bearer " + token }),
        ...(body !== undefined && { "content-type": "application/json" })
      },
      signal: AbortSignal.timeout(30000)
    }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, text, reused: req.reusedSocket }));
    });
    req.on("error", reject);
    req.end(typeof body === "string" ? body : JSON.stringify(body));
  });
}

export function client(metrics, ports, host) {
  let next = 0;
  return async (path, options = {}) => {
    const { expected = 200, metric, replica = next++ % ports.length } = options;
    const start = performance.now();
    const target = path === "/" ? "/" : "/api-proxy" + path;
    let response;
    try {
      response = await visit(ports[replica], host, target, { ...options, agent: options.agent ?? metrics.agent });
    } catch (error) {
      metrics.record(metric, 0, false, start);
      const code = /^[A-Z_]+$/.test(error.code) ? error.code : "unknown";
      throw new TrialError((metric ?? "setup") + " transport failure " + code);
    }
    const { status, text } = response;
    const accepted = [expected].flat().includes(status);
    metrics.record(metric, status, accepted, start, response.reused);
    if (!accepted) throw new TrialError((metric ?? "setup") + " unexpected HTTP " + status);
    if (path === "/") return text;
    if (status === 421 || status === 503) return null;
    return text ? JSON.parse(text) : null;
  };
}
