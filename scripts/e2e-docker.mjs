import http from "node:http";
import assert from "node:assert/strict";

const BASE_URL = (process.env.E2E_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");

function openSse(url) {
  const events = [];
  let buffer = "";
  let req;
  let resRef = null;
  let statusCode = 0;
  let contentType = "";

  const ready = new Promise((resolve, reject) => {
    req = http.get(url, (res) => {
      resRef = res;
      statusCode = res.statusCode ?? 0;
      contentType = String(res.headers["content-type"] || "");
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(":")) continue;
          let event = "";
          let dataRaw = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
          }
          if (event && dataRaw) {
            events.push({ event, data: JSON.parse(dataRaw) });
          }
        }
      });
      resolve();
    });
    req.on("error", reject);
  });

  async function waitFor(type, timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const match = events.find((e) => e.event === type);
      if (match) return match;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(
      `Timed out waiting for SSE event "${type}". Received: ${events.map((e) => e.event).join(", ")}`
    );
  }

  return {
    ready,
    waitFor,
    getMeta: () => ({ statusCode, contentType }),
    close: () => {
      resRef?.destroy();
      req?.destroy();
    },
  };
}

async function jsonFetch(path, options) {
  const res = await fetch(`${BASE_URL}${path}`, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, json };
}

async function verifyPersistence(serviceId, incidentId) {
  const health = await jsonFetch("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.status, "ok");

  const services = await jsonFetch("/api/services");
  assert.equal(services.status, 200);
  const foundService = services.json.services.find((s) => s.id === serviceId);
  assert.ok(foundService, `Expected service ${serviceId} to persist across API restart`);

  const incidents = await jsonFetch(`/api/incidents?serviceId=${encodeURIComponent(serviceId)}`);
  assert.equal(incidents.status, 200);
  const foundIncident = incidents.json.find((i) => i.id === incidentId);
  assert.ok(foundIncident, `Expected incident ${incidentId} to persist across API restart`);
  assert.equal(foundIncident.status, "resolved");

  const audit = await jsonFetch(`/api/audit?serviceId=${encodeURIComponent(serviceId)}`);
  assert.equal(audit.status, 200);
  assert.ok(audit.json.length >= 1, "Expected audit entry to persist across API restart");

  const checks = await jsonFetch(`/api/services/${encodeURIComponent(serviceId)}/health-checks`);
  assert.equal(checks.status, 200);
  assert.ok(checks.json.history.length >= 1, "Expected health check to persist across API restart");

  console.log(
    JSON.stringify({
      mode: "verify-persistence",
      ok: true,
      serviceId,
      incidentId,
      auditCount: audit.json.length,
      healthCheckCount: checks.json.history.length,
    })
  );
}

async function runFullDockerE2e() {
  // 1. Verify SPA served by nginx
  const htmlRes = await fetch(`${BASE_URL}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(html.includes('<div id="app"></div>'), "Expected SPA root element");
  assert.ok(html.includes("/assets/"), "Expected built Vite asset reference");

  // 2. Verify API health through nginx proxy
  const health = await jsonFetch("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.status, "ok");

  // 3. Open live SSE stream through nginx proxy
  const sse = openSse(`${BASE_URL}/api/events`);
  await sse.ready;
  const meta = sse.getMeta();
  assert.equal(meta.statusCode, 200);
  assert.ok(meta.contentType.includes("text/event-stream"));
  await sse.waitFor("connected");

  try {
    // 4. Register service -> SSE service.registered
    const created = await jsonFetch("/api/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "docker-e2e-svc",
        externalId: "docker-e2e-ctr",
        integration: "e2e",
      }),
    });
    assert.equal(created.status, 201);
    const serviceId = created.json.id;
    await sse.waitFor("service.registered");

    // 5. Run health check -> SSE health.checked
    const hc = await jsonFetch(`/api/services/${serviceId}/health-check`, { method: "POST" });
    assert.equal(hc.status, 200);
    await sse.waitFor("health.checked");

    // 6. Request & confirm L2 operation -> SSE operation.requested, operation.confirmed, audit.recorded
    const reqOp = await jsonFetch("/api/operations/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId, action: "restart" }),
    });
    assert.equal(reqOp.status, 201);
    const { operation } = reqOp.json;
    await sse.waitFor("operation.requested");

    const confOp = await jsonFetch(`/api/operations/${operation.id}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: operation.confirmationToken }),
    });
    assert.equal(confOp.status, 200);
    await sse.waitFor("operation.confirmed");
    await sse.waitFor("audit.recorded");

    // 7. Create & resolve incident -> SSE incident.created, incident.updated
    const inc = await jsonFetch("/api/incidents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceId,
        title: "Docker Compose E2E Incident",
        severity: "medium",
      }),
    });
    assert.equal(inc.status, 201);
    const incidentId = inc.json.id;
    await sse.waitFor("incident.created");

    const upd = await jsonFetch(`/api/incidents/${incidentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    assert.equal(upd.status, 200);
    await sse.waitFor("incident.updated");

    // 8. MCP JSON-RPC check through nginx
    const mcp = await jsonFetch("/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(mcp.status, 200);
    assert.equal(mcp.json.result.tools.length, 5);

    console.log(
      JSON.stringify({
        mode: "full",
        ok: true,
        baseUrl: BASE_URL,
        serviceId,
        incidentId,
      })
    );
  } finally {
    sse.close();
  }
}

const args = process.argv.slice(2);
if (args[0] === "--verify-persistence") {
  const [, serviceId, incidentId] = args;
  assert.ok(serviceId && incidentId, "Usage: --verify-persistence <serviceId> <incidentId>");
  await verifyPersistence(serviceId, incidentId);
} else {
  await runFullDockerE2e();
}
