import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { DockerEngineAdapter, decodeDockerLogs } from "../../src/adapters/dockerEngineAdapter.ts";
import { createAdaptersFromEnv } from "../../src/config/env.ts";

function frameDockerLog(streamType: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

describe("DockerEngineAdapter", () => {
  let activeServer: http.Server | null = null;

  afterEach(async () => {
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
      activeServer = null;
    }
  });

  async function startMockDockerServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
  ): Promise<string> {
    activeServer = http.createServer(handler);
    await new Promise<void>((resolve) => {
      activeServer!.listen(0, "localhost", () => resolve());
    });
    const addr = activeServer.address() as AddressInfo;
    return `http://localhost:${addr.port}`;
  }

  it("maps container inspect states to running, unhealthy, stopped, unknown (404), and throws on daemon error (500)", async () => {
    const baseUrl = await startMockDockerServer((req, res) => {
      if (req.url === "/containers/running-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: { Running: true, Status: "running", Health: { Status: "healthy" } },
          })
        );
        return;
      }
      if (req.url === "/containers/unhealthy-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: { Running: true, Status: "running", Health: { Status: "unhealthy" } },
          })
        );
        return;
      }
      if (req.url === "/containers/stopped-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: { Running: false, Status: "exited" },
          })
        );
        return;
      }
      if (req.url === "/containers/missing-ctr/json") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "No such container" }));
        return;
      }
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Internal daemon error" }));
    });

    const adapter = new DockerEngineAdapter({ baseUrl });

    expect(await adapter.getContainerStatus("running-ctr")).toBe("running");
    expect(await adapter.getContainerStatus("unhealthy-ctr")).toBe("unhealthy");
    expect(await adapter.getContainerStatus("stopped-ctr")).toBe("stopped");
    expect(await adapter.getContainerStatus("missing-ctr")).toBe("unknown");
    await expect(adapter.getContainerStatus("error-ctr")).rejects.toThrow(/500/);
  });

  it("computes CPU percentage, memory usage excluding cache, limit, and uptime from container stats and inspect", async () => {
    const startedAt = new Date(Date.now() - 120_000).toISOString();

    const baseUrl = await startMockDockerServer((req, res) => {
      if (req.url === "/containers/jellyfin/stats?stream=false") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            cpu_stats: {
              cpu_usage: { total_usage: 2_000_000_000 },
              system_cpu_usage: 20_000_000_000,
              online_cpus: 2,
            },
            precpu_stats: {
              cpu_usage: { total_usage: 1_000_000_000 },
              system_cpu_usage: 10_000_000_000,
            },
            memory_stats: {
              usage: 600_000_000,
              limit: 2_000_000_000,
              stats: { cache: 100_000_000 },
            },
          })
        );
        return;
      }
      if (req.url === "/containers/jellyfin/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: { Running: true, Status: "running", StartedAt: startedAt },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    const adapter = new DockerEngineAdapter({ baseUrl });
    const metrics = await adapter.getContainerMetrics("jellyfin");

    expect(metrics.cpuPercent).toBe(20);
    expect(metrics.memoryUsedBytes).toBe(500_000_000);
    expect(metrics.memoryLimitBytes).toBe(2_000_000_000);
    expect(metrics.uptimeSeconds).toBeGreaterThanOrEqual(119);
    expect(metrics.uptimeSeconds).toBeLessThanOrEqual(125);
  });

  it("decodes multiplexed Docker stdout/stderr log frames and parses timestamps and log levels", async () => {
    let requestedUrl = "";
    const frame1 = frameDockerLog(1, "2026-11-20T19:00:00.000Z Server started listening\n");
    const frame2 = frameDockerLog(
      1,
      "2026-11-20T19:01:00.000Z WARN cache approaching capacity\n"
    );
    const frame3 = frameDockerLog(
      2,
      "2026-11-20T19:02:00.000Z Fatal exception connecting to db\n"
    );
    const bodyBuffer = Buffer.concat([frame1, frame2, frame3]);

    const baseUrl = await startMockDockerServer((req, res) => {
      requestedUrl = req.url || "";
      res.writeHead(200, { "Content-Type": "application/vnd.docker.multiplexed-stream" });
      res.end(bodyBuffer);
    });

    const adapter = new DockerEngineAdapter({ baseUrl });
    const entries = await adapter.getContainerLogs("jellyfin", {
      limit: 50,
      since: "2026-11-20T18:55:00.000Z",
    });

    expect(requestedUrl).toContain("/containers/jellyfin/logs?");
    expect(requestedUrl).toContain("tail=50");
    expect(requestedUrl).toContain("since=");
    expect(entries).toEqual([
      {
        timestamp: "2026-11-20T19:00:00.000Z",
        level: "info",
        message: "Server started listening",
      },
      {
        timestamp: "2026-11-20T19:01:00.000Z",
        level: "warn",
        message: "WARN cache approaching capacity",
      },
      {
        timestamp: "2026-11-20T19:02:00.000Z",
        level: "error",
        message: "Fatal exception connecting to db",
      },
    ]);
  });

  it("checkHealth reports healthy/unhealthy with latency and error codes", async () => {
    const baseUrl = await startMockDockerServer((req, res) => {
      if (req.url === "/containers/ok-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ State: { Running: true, Status: "running" } }));
        return;
      }
      if (req.url === "/containers/sick-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: { Running: true, Status: "running", Health: { Status: "unhealthy" } },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });

    const adapter = new DockerEngineAdapter({ baseUrl });

    const okHealth = await adapter.checkHealth("ok-ctr");
    expect(okHealth.status).toBe("healthy");
    expect(okHealth.latencyMs).toBeGreaterThanOrEqual(0);
    expect(okHealth.errorCode).toBeUndefined();

    const sickHealth = await adapter.checkHealth("sick-ctr");
    expect(sickHealth.status).toBe("unhealthy");
    expect(sickHealth.errorCode).toBe("CONTAINER_UNHEALTHY");

    const missingHealth = await adapter.checkHealth("missing-ctr");
    expect(missingHealth.status).toBe("unhealthy");
    expect(missingHealth.errorCode).toBe("CONTAINER_NOT_FOUND");
  });

  it("executeContainerAction posts start/stop/restart accepting 204/304 and rejects unsupported actions", async () => {
    const calls: { method?: string; url?: string }[] = [];

    const baseUrl = await startMockDockerServer((req, res) => {
      calls.push({ method: req.method, url: req.url });
      if (req.url === "/containers/vw/restart") {
        res.writeHead(204).end();
        return;
      }
      if (req.url === "/containers/vw/start") {
        res.writeHead(304).end();
        return;
      }
      res.writeHead(404).end();
    });

    const adapter = new DockerEngineAdapter({ baseUrl });

    await adapter.executeContainerAction("vw", "restart");
    await adapter.executeContainerAction("vw", "start");

    expect(calls).toEqual([
      { method: "POST", url: "/containers/vw/restart" },
      { method: "POST", url: "/containers/vw/start" },
    ]);

    await expect(adapter.executeContainerAction("vw", "remove")).rejects.toThrow(/Unsupported/);
    await expect(adapter.executeContainerAction("vw", "stop")).rejects.toThrow(/404/);
  });

  it("createAdaptersFromEnv wires DockerEngineAdapter when DOCKER_HOST or DOCKER_SOCKET_PATH is configured and omits it when unset", () => {
    expect(createAdaptersFromEnv({})).toEqual({});
    expect(
      createAdaptersFromEnv({
        DOCKER_HOST: "your_docker_proxy_url_here",
        DOCKER_SOCKET_PATH: "your_docker_socket_path_here",
      })
    ).toEqual({});

    const withHost = createAdaptersFromEnv({ DOCKER_HOST: "http://localhost:2375" });
    expect(withHost.dockerClient).toBeInstanceOf(DockerEngineAdapter);

    const withSocket = createAdaptersFromEnv({ DOCKER_SOCKET_PATH: "/var/run/docker.sock" });
    expect(withSocket.dockerClient).toBeInstanceOf(DockerEngineAdapter);
  });

  it("routes npipe:// DOCKER_HOST values through socketPath transport", async () => {
    const pipePath =
      process.platform === "win32"
        ? `//./pipe/homelab-docker-test-${crypto.randomUUID()}`
        : path.join(os.tmpdir(), `homelab-docker-test-${crypto.randomUUID()}.sock`);

    const pipeServer = http.createServer((req, res) => {
      if (req.url === "/containers/pipe-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ State: { Running: true, Status: "running" } }));
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve, reject) => {
      pipeServer.once("error", reject);
      pipeServer.listen(pipePath, () => resolve());
    });

    try {
      const adapters = createAdaptersFromEnv({ DOCKER_HOST: `npipe://${pipePath}` });
      const status = await adapters.dockerClient!.getContainerStatus("pipe-ctr");
      expect(status).toBe("running");
    } finally {
      await new Promise<void>((resolve) => pipeServer.close(() => resolve()));
    }
  });

  it("streams chunked multiplexed and TTY container logs and stops cleanly", async () => {
    const entries: any[] = [];
    let ended = false;
    let requestedUrl = "";

    const frame1 = frameDockerLog(1, "2026-11-28T21:00:00.000Z First chunked line\n");
    const frame2 = frameDockerLog(2, "2026-11-28T21:00:01.000Z Error line across chunks\n");

    const baseUrl = await startMockDockerServer((req, res) => {
      requestedUrl = req.url || "";
      res.writeHead(200, { "Content-Type": "application/vnd.docker.multiplexed-stream" });
      res.write(frame1.subarray(0, 5));
      setTimeout(() => {
        res.write(Buffer.concat([frame1.subarray(5), frame2.subarray(0, 12)]));
      }, 15);
      setTimeout(() => {
        res.end(frame2.subarray(12));
      }, 30);
    });

    const adapter = new DockerEngineAdapter({ baseUrl });
    const stop = adapter.streamContainerLogs(
      "jellyfin",
      (entry) => entries.push(entry),
      {
        tail: 25,
        onEnd: () => {
          ended = true;
        },
      }
    );

    await new Promise<void>((resolve) => {
      const check = () => (ended ? resolve() : setTimeout(check, 10));
      check();
    });
    stop();

    expect(requestedUrl).toContain("follow=true");
    expect(requestedUrl).toContain("tail=25");
    expect(entries).toEqual([
      {
        timestamp: "2026-11-28T21:00:00.000Z",
        level: "info",
        message: "First chunked line",
      },
      {
        timestamp: "2026-11-28T21:00:01.000Z",
        level: "error",
        message: "Error line across chunks",
      },
    ]);

    // TTY stream + explicit stop()
    const ttyEntries: any[] = [];
    let serverSocketClosed = false;
    const ttyUrl = await startMockDockerServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.write("2026-11-28T21:05:00.000Z TTY line 1\n2026-11-28T21:05:01.000Z WARN ");
      res.on("close", () => {
        serverSocketClosed = true;
      });
    });

    const ttyAdapter = new DockerEngineAdapter({ baseUrl: ttyUrl });
    const stopTty = ttyAdapter.streamContainerLogs("tty-ctr", (e) => ttyEntries.push(e));
    await new Promise((r) => setTimeout(r, 40));
    stopTty();
    await new Promise((r) => setTimeout(r, 20));

    expect(ttyEntries).toEqual([
      {
        timestamp: "2026-11-28T21:05:00.000Z",
        level: "info",
        message: "TTY line 1",
      },
    ]);
    expect(serverSocketClosed).toBe(true);
  });

  it('decodeDockerLogs classifies logfmt/logrus structured stderr logs by explicit level (including info messages containing "Error")', () => {
    const frames = [
      frameDockerLog(
        2,
        '2026-12-06T19:00:00.000Z time="2026-12-06T19:00:00Z" level=info msg="Unable to update container: Error response from daemon: pull access denied"\n'
      ),
      frameDockerLog(
        2,
        '2026-12-06T19:00:01.000Z time="2026-12-06T19:00:01Z" level="debug" msg="Checking container"\n'
      ),
      frameDockerLog(2, '2026-12-06T19:00:02.000Z level=TRACE msg="low-level trace"\n'),
      frameDockerLog(
        2,
        '2026-12-06T19:00:03.000Z time="2026-12-06T19:00:03Z" level=warning msg="Rate limit near threshold"\n'
      ),
      frameDockerLog(2, '2026-12-06T19:00:04.000Z level="warn" msg="Retrying request"\n'),
      frameDockerLog(2, '2026-12-06T19:00:05.000Z level=fatal msg="Cannot connect"\n'),
      frameDockerLog(2, '2026-12-06T19:00:06.000Z level=err msg="Request failed"\n'),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["info", "info", "info", "warn", "warn", "error", "error"]);
  });

  it("decodeDockerLogs classifies JSON structured stderr logs by explicit level", () => {
    const frames = [
      frameDockerLog(
        2,
        '2026-12-06T19:01:00.000Z {"level":"info","msg":"Sync finished with Error count 0"}\n'
      ),
      frameDockerLog(2, '2026-12-06T19:01:01.000Z {"level": "DEBUG", "msg": "verbose payload"}\n'),
      frameDockerLog(2, '2026-12-06T19:01:02.000Z {"level":"warn","msg":"High memory"}\n'),
      frameDockerLog(2, '2026-12-06T19:01:03.000Z {"level":"WARNING","msg":"Slow query"}\n'),
      frameDockerLog(2, '2026-12-06T19:01:04.000Z {"level":"critical","msg":"Disk full"}\n'),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["info", "info", "warn", "warn", "error"]);
  });

  it("decodeDockerLogs classifies bracketed and leading level prefixes on stderr by explicit level", () => {
    const frames = [
      frameDockerLog(2, "2026-12-06T19:02:00.000Z [INFO] Completed sync with 0 Error responses\n"),
      frameDockerLog(2, "2026-12-06T19:02:01.000Z DEBUG - Starting worker loop\n"),
      frameDockerLog(2, "2026-12-06T19:02:02.000Z WARN: Retrying connection\n"),
      frameDockerLog(2, "2026-12-06T19:02:03.000Z [warning] Disk usage at 85%\n"),
      frameDockerLog(2, "2026-12-06T19:02:04.000Z [ERROR] Database refused connection\n"),
      frameDockerLog(2, "2026-12-06T19:02:05.000Z CRITICAL| Out of memory\n"),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["info", "info", "warn", "warn", "error", "error"]);
  });

  it("decodeDockerLogs falls back to error for unstructured stderr lines and preserves stdout keyword heuristics", () => {
    const frames = [
      frameDockerLog(2, "2026-12-06T19:03:00.000Z Fatal exception connecting to db\n"),
      frameDockerLog(2, "2026-12-06T19:03:01.000Z unexpected failure\n"),
      frameDockerLog(1, "2026-12-06T19:03:02.000Z Server started listening\n"),
      frameDockerLog(1, "2026-12-06T19:03:03.000Z Cache warning: high eviction rate\n"),
      frameDockerLog(1, "2026-12-06T19:03:04.000Z Unhandled exception in worker\n"),
      frameDockerLog(1, "2026-12-06T19:03:05.000Z Information about startup\n"),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["error", "error", "info", "warn", "error", "info"]);
  });

  it("getContainerLogs and streamContainerLogs preserve structured stderr log levels end to end", async () => {
    const frames = [
      frameDockerLog(
        2,
        '2026-12-06T19:04:00.000Z time="2026-12-06T19:04:00Z" level=info msg="Unable to update container: Error response from daemon"\n'
      ),
      frameDockerLog(2, '2026-12-06T19:04:01.000Z {"level":"warn","msg":"High latency"}\n'),
      frameDockerLog(2, "2026-12-06T19:04:02.000Z [INFO] Session done\n"),
      frameDockerLog(2, "2026-12-06T19:04:03.000Z unexpected panic in child process\n"),
    ];
    const bodyBuffer = Buffer.concat(frames);

    const baseUrl = await startMockDockerServer((req, res) => {
      if (req.url?.startsWith("/containers/watchtower/logs?")) {
        res.writeHead(200, { "Content-Type": "application/vnd.docker.multiplexed-stream" });
        res.end(bodyBuffer);
        return;
      }
      res.writeHead(404).end();
    });

    const adapter = new DockerEngineAdapter({ baseUrl });

    const snapshot = await adapter.getContainerLogs("watchtower");
    expect(snapshot.map((entry) => entry.level)).toEqual(["info", "warn", "info", "error"]);

    const streamed: { level: string }[] = [];
    let ended = false;
    const stop = adapter.streamContainerLogs(
      "watchtower",
      (entry) => streamed.push(entry),
      {
        onEnd: () => {
          ended = true;
        },
      }
    );

    await new Promise<void>((resolve) => {
      const check = () => (ended ? resolve() : setTimeout(check, 10));
      check();
    });
    stop();

    expect(streamed.map((entry) => entry.level)).toEqual(["info", "warn", "info", "error"]);
  });

  it("decodeDockerLogs classifies Bazarr, Python, Waitress, and timestamped stderr logs by explicit level", () => {
    const frames = [
      frameDockerLog(
        2,
        "2026-12-22T23:20:53.550798988Z 2026-12-22 18:20:53,550 - root                             (a1b2c3d4e5f6) :  INFO (scheduler:78) - Scheduler will use this timezone: UTC\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:55.978430781Z 2026-12-22 18:20:55,977 - waitress                         (a1b2c3d4e5f6) :  INFO (wasyncore:449) - BAZARR is started and waiting for requests on: http://localhost:6767\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:56.000000000Z 2026-12-22 18:20:56,000 - root                             (a1b2c3d4e5f6) :  INFO (series:168) - Finished sync with Error count 0\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:57.000000000Z 2026-12-22 18:20:57,000 - root                             (a1b2c3d4e5f6) :  DEBUG (main:12) - Verbose check\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:58.000000000Z 2026-12-22 18:20:58,000 - root                             (a1b2c3d4e5f6) :  WARNING (signalr_client:130) - Reconnecting to Sonarr\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:59.000000000Z 2026-12-22 18:20:59,000 - root                             (a1b2c3d4e5f6) :  ERROR (subtitles:44) - Provider failed\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:21:00.000000000Z 2026-12-22 18:21:00,000 - root                             (a1b2c3d4e5f6) :  CRITICAL (main:99) - Fatal startup error\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:21:01.000000000Z 2026-12-22 18:20:53,550 - uvicorn.access - INFO - GET /health 200 OK\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:21:02.000000000Z [2026-12-22 18:20:53 +0000] [1] [INFO] Starting gunicorn\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:21:03.000000000Z 2026/12/22 18:20:53 [notice] 1#1: start worker processes\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:21:04.000000000Z 2026-12-22 18:20:53.123 [worker-1] WARN Retrying\n"
      ),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual([
      "info",
      "info",
      "info",
      "info",
      "warn",
      "error",
      "error",
      "info",
      "info",
      "info",
      "warn",
    ]);
  });

  it("decodeDockerLogs treats netcat succeeded probes on stderr as info and keeps failures as error", () => {
    const frames = [
      frameDockerLog(
        2,
        "2026-12-22T23:20:55.159695113Z Connection to localhost (loopback) 6767 port [tcp/*] succeeded!\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:55.200000000Z Connection to localhost (loopback) 6767 port [tcp/*] failed: Connection refused\n"
      ),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["info", "error"]);
  });

  it("decodeDockerLogs does not misclassify unstructured timestamped stderr lines containing lowercase level words", () => {
    const frames = [
      frameDockerLog(2, "2026-12-22T23:22:00.000Z 2026-12-22 18:20:53 Failed to fetch info: timeout\n"),
      frameDockerLog(2, "2026-12-22T23:22:01.000Z 2026-12-22 18:20:53 auth: info missing from token\n"),
      frameDockerLog(2, "2026-12-22T23:22:02.000Z 2026-12-22 18:20:53 - auth - failed to connect\n"),
    ];

    const levels = decodeDockerLogs(Buffer.concat(frames)).map((entry) => entry.level);
    expect(levels).toEqual(["error", "error", "error"]);
  });

  it("getContainerLogs and streamContainerLogs preserve Bazarr stderr log levels end to end", async () => {
    const frames = [
      frameDockerLog(
        2,
        "2026-12-22T23:20:53.550798988Z 2026-12-22 18:20:53,550 - root                             (a1b2c3d4e5f6) :  INFO (scheduler:78) - Scheduler will use this timezone: UTC\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:55.159695113Z Connection to localhost (loopback) 6767 port [tcp/*] succeeded!\n"
      ),
      frameDockerLog(
        2,
        "2026-12-22T23:20:59.000000000Z 2026-12-22 18:20:59,000 - root                             (a1b2c3d4e5f6) :  ERROR (subtitles:44) - Provider failed\n"
      ),
    ];
    const bodyBuffer = Buffer.concat(frames);

    const baseUrl = await startMockDockerServer((req, res) => {
      if (req.url?.startsWith("/containers/bazarr/logs?")) {
        res.writeHead(200, { "Content-Type": "application/vnd.docker.multiplexed-stream" });
        res.end(bodyBuffer);
        return;
      }
      res.writeHead(404).end();
    });

    const adapter = new DockerEngineAdapter({ baseUrl });

    const snapshot = await adapter.getContainerLogs("bazarr");
    expect(snapshot.map((entry) => entry.level)).toEqual(["info", "info", "error"]);

    const streamed: { level: string }[] = [];
    let ended = false;
    const stop = adapter.streamContainerLogs(
      "bazarr",
      (entry) => streamed.push(entry),
      {
        onEnd: () => {
          ended = true;
        },
      }
    );

    await new Promise<void>((resolve) => {
      const check = () => (ended ? resolve() : setTimeout(check, 10));
      check();
    });
    stop();

    expect(streamed.map((entry) => entry.level)).toEqual(["info", "info", "error"]);
  });
});
