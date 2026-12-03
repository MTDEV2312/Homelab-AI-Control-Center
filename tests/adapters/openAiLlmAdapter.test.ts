import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { buildApp } from "../../src/app.ts";
import { OpenAiLlmAdapter } from "../../src/adapters/openAiLlmAdapter.ts";
import { createAdaptersFromEnv } from "../../src/config/env.ts";

describe("OpenAiLlmAdapter", () => {
  let activeServer: http.Server | null = null;

  afterEach(async () => {
    if (activeServer) {
      activeServer.closeAllConnections?.();
      await new Promise<void>((resolve) => activeServer!.close(() => resolve()));
      activeServer = null;
    }
  });

  async function startMockLlmServer(
    handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
  ): Promise<string> {
    activeServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res));
    });
    await new Promise<void>((resolve) => {
      activeServer!.listen(0, "localhost", () => resolve());
    });
    const addr = activeServer.address() as AddressInfo;
    return `http://localhost:${addr.port}`;
  }

  it("returns structured diagnosis from OpenAI-compatible /v1/chat/completions with Bearer auth and redacted secrets", async () => {
    let receivedAuth: string | undefined;
    let receivedBody: Record<string, unknown> | undefined;

    const baseUrl = await startMockLlmServer((req, rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        receivedAuth = req.headers["authorization"];
        receivedBody = JSON.parse(rawBody) as Record<string, unknown>;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    diagnosis: {
                      facts: ["Container jellyfin exited with code 137"],
                      hypotheses: ["Memory limit reached"],
                      evidence: ["Log line: Bearer sample_bearer_value"],
                      recommendations: ["Increase memory limit to 2GB"],
                    },
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const app = buildApp({
      authEnabled: false,
      llmProvider: new OpenAiLlmAdapter({
        baseUrl,
        model: "llama3.2",
        apiKey: "test-llm-key",
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Why did jellyfin crash?", serviceId: "srv-1" },
      });

      expect(receivedAuth).toBe("Bearer test-llm-key");
      expect(receivedBody?.model).toBe("llama3.2");
      expect(receivedBody?.response_format).toEqual({ type: "json_object" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        query: "Why did jellyfin crash?",
        toolTraces: [],
        diagnosis: {
          facts: ["Container jellyfin exited with code 137"],
          hypotheses: ["Memory limit reached"],
          evidence: ["Log line: Bearer [REDACTED]"],
          recommendations: ["Increase memory limit to 2GB"],
        },
      });
    } finally {
      await app.close();
    }
  });

  it("omits Authorization header when apiKey is not provided", async () => {
    let hasAuthHeader = true;

    const baseUrl = await startMockLlmServer((req, _rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        hasAuthHeader = "authorization" in req.headers;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    diagnosis: {
                      facts: ["Ollama responded locally"],
                      hypotheses: [],
                      evidence: [],
                      recommendations: [],
                    },
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const app = buildApp({
      authEnabled: false,
      llmProvider: new OpenAiLlmAdapter({
        baseUrl: `${baseUrl}/v1`,
        model: "qwen2.5",
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Check status" },
      });

      expect(hasAuthHeader).toBe(false);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        query: "Check status",
        toolTraces: [],
        diagnosis: {
          facts: ["Ollama responded locally"],
          hypotheses: [],
          evidence: [],
          recommendations: [],
        },
      });
    } finally {
      await app.close();
    }
  });

  it("createAdaptersFromEnv wires llmProvider from LLM_BASE_URL and LLM_MODEL while ignoring placeholders and partial config", async () => {
    const placeholderAdapters = createAdaptersFromEnv({
      LLM_BASE_URL: "your_llm_base_url_here",
      LLM_MODEL: "your_llm_model_here",
      LLM_API_KEY: "your_llm_api_key_here",
    });
    expect(placeholderAdapters.llmProvider).toBeUndefined();

    const unconfiguredApp = buildApp({ ...placeholderAdapters, authEnabled: false });
    try {
      const unconfiguredRes = await unconfiguredApp.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Check status" },
      });
      expect(unconfiguredRes.statusCode).toBe(503);
      expect(unconfiguredRes.json()).toEqual({
        error: "LLM provider is not configured or unavailable",
      });
    } finally {
      await unconfiguredApp.close();
    }

    expect(
      createAdaptersFromEnv({ LLM_BASE_URL: "http://localhost:11434/v1" }).llmProvider
    ).toBeUndefined();
    expect(
      createAdaptersFromEnv({ LLM_MODEL: "llama3.2" }).llmProvider
    ).toBeUndefined();

    let hasAuthHeader = true;
    const baseUrl = await startMockLlmServer((req, _rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        hasAuthHeader = "authorization" in req.headers;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    diagnosis: {
                      facts: ["Wired from env"],
                      hypotheses: [],
                      evidence: [],
                      recommendations: [],
                    },
                  }),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const adapters = createAdaptersFromEnv({
      LLM_BASE_URL: baseUrl,
      LLM_MODEL: "llama3.2",
      LLM_API_KEY: "your_llm_api_key_here",
      LLM_TIMEOUT_MS: "15000",
    });
    expect(adapters.llmProvider).toBeDefined();

    const app = buildApp({ ...adapters, authEnabled: false });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Check env wiring" },
      });

      expect(hasAuthHeader).toBe(false);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        query: "Check env wiring",
        toolTraces: [],
        diagnosis: {
          facts: ["Wired from env"],
          hypotheses: [],
          evidence: [],
          recommendations: [],
        },
      });
    } finally {
      await app.close();
    }
  });

  it("executes multi-step read-only tool calls and feeds live toolResults into subsequent chat prompts", async () => {
    const sentPayloads: Array<Record<string, any>> = [];

    const baseUrl = await startMockLlmServer((req, rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const parsedBody = JSON.parse(rawBody) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userMessage = parsedBody.messages?.find((m) => m.role === "user")?.content ?? "{}";
        sentPayloads.push(JSON.parse(userMessage) as Record<string, any>);

        res.writeHead(200, { "Content-Type": "application/json" });
        const content =
          sentPayloads.length === 1
            ? { toolCall: { tool: "list_services", parameters: {} } }
            : {
                diagnosis: {
                  facts: ["Service jellyfin is running"],
                  hypotheses: ["Healthy container"],
                  evidence: ["list_services returned running"],
                  recommendations: ["No action needed"],
                },
              };

        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: JSON.stringify(content) } }],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const app = buildApp({
      authEnabled: false,
      dockerClient: {
        async getContainerStatus() {
          return "running";
        },
      },
      llmProvider: new OpenAiLlmAdapter({ baseUrl, model: "llama3.2" }),
    });

    try {
      await app.inject({
        method: "POST",
        url: "/api/services",
        payload: { name: "jellyfin", externalId: "jf-ctr", integration: "docker" },
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Is jellyfin healthy?" },
      });

      expect(sentPayloads).toHaveLength(2);
      expect(sentPayloads[0].step).toBe(0);
      expect(sentPayloads[0].toolResults).toEqual([]);
      expect(
        (sentPayloads[0].availableTools as Array<{ name: string }>).some(
          (t) => t.name === "list_services"
        )
      ).toBe(true);

      expect(sentPayloads[1].step).toBe(1);
      expect(sentPayloads[1].toolResults).toHaveLength(1);
      expect(sentPayloads[1].toolResults[0].tool).toBe("list_services");
      expect(JSON.stringify(sentPayloads[1].toolResults[0].result)).toContain("jellyfin");

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.toolTraces).toHaveLength(1);
      expect(body.toolTraces[0].tool).toBe("list_services");
      expect(body.toolTraces[0].parameters).toEqual({});
      expect(body.diagnosis).toEqual({
        facts: ["Service jellyfin is running"],
        hypotheses: ["Healthy container"],
        evidence: ["list_services returned running"],
        recommendations: ["No action needed"],
      });
    } finally {
      await app.close();
    }
  });

  it("returns a pending recovery operation from proposedAction while ignoring unsupported action values", async () => {
    const executedActions: string[] = [];
    let callCount = 0;
    let serviceId = "";

    const baseUrl = await startMockLlmServer((req, _rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        callCount += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        const content =
          callCount === 1
            ? {
                diagnosis: {
                  facts: ["Container unhealthy"],
                  hypotheses: ["Stuck worker"],
                  evidence: ["Health check failed"],
                  recommendations: ["Restart service"],
                },
                proposedAction: { action: "restart", serviceId },
              }
            : {
                diagnosis: {
                  facts: ["disk clean"],
                  hypotheses: [],
                  evidence: [],
                  recommendations: [],
                },
                proposedAction: { action: "delete_everything", serviceId },
              };

        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: JSON.stringify(content) } }],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const app = buildApp({
      authEnabled: false,
      dockerClient: {
        async getContainerStatus() {
          return "unhealthy";
        },
        async executeContainerAction(_containerId, action) {
          executedActions.push(action);
        },
      },
      llmProvider: new OpenAiLlmAdapter({ baseUrl, model: "llama3.2" }),
    });

    try {
      const createRes = await app.inject({
        method: "POST",
        url: "/api/services",
        payload: { name: "sonarr", externalId: "sonarr-ctr", integration: "docker" },
      });
      serviceId = createRes.json().id;

      const validRes = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Fix sonarr", serviceId },
      });
      expect(validRes.statusCode).toBe(200);
      const validBody = validRes.json();
      expect(validBody.proposedOperation).toMatchObject({
        serviceId,
        action: "restart",
        riskLevel: "L2",
        status: "pending",
        actor: "assistant",
      });
      expect(typeof validBody.proposedOperation.confirmationToken).toBe("string");
      expect(validBody.proposedOperation.confirmationToken.length).toBeGreaterThan(0);
      expect(executedActions).toEqual([]);

      const invalidActionRes = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Check disk", serviceId },
      });
      expect(invalidActionRes.statusCode).toBe(200);
      const invalidBody = invalidActionRes.json();
      expect(invalidBody.proposedOperation).toBeUndefined();
      expect(invalidBody.proposalRejectionReason).toBeUndefined();
      expect(invalidBody.diagnosis.facts).toEqual(["disk clean"]);
    } finally {
      await app.close();
    }
  });

  it("blocks autonomous write tool calls from the model, records audit rejection, and feeds the block back on the next step", async () => {
    const sentPayloads: Array<Record<string, any>> = [];
    const executedActions: string[] = [];
    let serviceId = "";

    const baseUrl = await startMockLlmServer((req, rawBody, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const parsedBody = JSON.parse(rawBody) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userMessage = parsedBody.messages?.find((m) => m.role === "user")?.content ?? "{}";
        sentPayloads.push(JSON.parse(userMessage) as Record<string, any>);

        res.writeHead(200, { "Content-Type": "application/json" });
        const content =
          sentPayloads.length === 1
            ? { toolCall: { tool: "restart_service", parameters: { serviceId } } }
            : {
                diagnosis: {
                  facts: ["Direct restart was blocked"],
                  hypotheses: [],
                  evidence: ["Write tool call rejected"],
                  recommendations: ["Confirm pending restart"],
                },
              };

        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: JSON.stringify(content) } }],
          })
        );
        return;
      }

      res.writeHead(404).end();
    });

    const app = buildApp({
      authEnabled: false,
      dockerClient: {
        async getContainerStatus() {
          return "running";
        },
        async executeContainerAction(_containerId, action) {
          executedActions.push(action);
        },
      },
      llmProvider: new OpenAiLlmAdapter({ baseUrl, model: "llama3.2" }),
    });

    try {
      const createRes = await app.inject({
        method: "POST",
        url: "/api/services",
        payload: { name: "jellyfin", externalId: "jf-ctr", integration: "docker" },
      });
      serviceId = createRes.json().id;

      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Restart jellyfin now", serviceId },
      });

      expect(executedActions).toEqual([]);
      expect(sentPayloads).toHaveLength(2);
      expect(sentPayloads[1].toolResults[0].tool).toBe("restart_service");
      expect(sentPayloads[1].toolResults[0].error).toMatch(/prohibited/i);

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.toolTraces[0].error).toMatch(/prohibited/i);
      expect(body.diagnosis.facts).toEqual(["Direct restart was blocked"]);

      const auditRes = await app.inject({
        method: "GET",
        url: `/api/audit?serviceId=${serviceId}`,
      });
      expect(auditRes.statusCode).toBe(200);
      expect(auditRes.json()).toContainEqual(
        expect.objectContaining({
          actor: "assistant",
          action: "restart",
          riskLevel: "L2",
          serviceId,
          outcome: "rejected",
        })
      );
    } finally {
      await app.close();
    }
  });

  it("returns 503 with provider error when LLM returns non-2xx HTTP status", async () => {
    const baseUrl = await startMockLlmServer((_req, _rawBody, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "model overloaded" } }));
    });

    const app = buildApp({
      authEnabled: false,
      llmProvider: new OpenAiLlmAdapter({ baseUrl, model: "llama3.2" }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Why is jellyfin slow?" },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json().error).toMatch(/LLM provider.*503/i);
    } finally {
      await app.close();
    }
  });

  it("aborts slow LLM request on timeout and returns 503 provider timeout error", async () => {
    const baseUrl = await startMockLlmServer((req, _rawBody, res) => {
      const timer = setTimeout(() => {
        if (res.writableEnded) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    diagnosis: {
                      facts: ["Too late"],
                      hypotheses: [],
                      evidence: [],
                      recommendations: [],
                    },
                  }),
                },
              },
            ],
          })
        );
      }, 400);

      res.on("close", () => clearTimeout(timer));
    });

    const app = buildApp({
      authEnabled: false,
      llmProvider: new OpenAiLlmAdapter({
        baseUrl,
        model: "llama3.2",
        timeoutMs: 50,
      }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Are services healthy?" },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json().error).toMatch(/LLM provider.*timed out/i);
    } finally {
      await app.close();
    }
  });

  it("returns 503 provider error when model returns empty or non-JSON content", async () => {
    let callCount = 0;

    const baseUrl = await startMockLlmServer((_req, _rawBody, res) => {
      callCount += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (callCount === 1) {
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Sorry, I cannot respond in JSON." } }],
          })
        );
        return;
      }

      res.end(JSON.stringify({ choices: [] }));
    });

    const app = buildApp({
      authEnabled: false,
      llmProvider: new OpenAiLlmAdapter({ baseUrl, model: "llama3.2" }),
    });

    try {
      const nonJsonRes = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Diagnose host" },
      });
      expect(nonJsonRes.statusCode).toBe(503);
      expect(nonJsonRes.json().error).toMatch(/LLM provider.*invalid JSON/i);

      const emptyRes = await app.inject({
        method: "POST",
        url: "/api/assistant/diagnose",
        payload: { query: "Diagnose host" },
      });
      expect(emptyRes.statusCode).toBe(503);
      expect(emptyRes.json().error).toMatch(/LLM provider.*empty/i);
    } finally {
      await app.close();
    }
  });

  it("throws when baseUrl or model is missing", () => {
    expect(() => new OpenAiLlmAdapter({ baseUrl: "   ", model: "llama3.2" })).toThrow(
      "OpenAiLlmAdapter requires both baseUrl and model"
    );
    expect(
      () => new OpenAiLlmAdapter({ baseUrl: "http://localhost:11434/v1", model: "   " })
    ).toThrow("OpenAiLlmAdapter requires both baseUrl and model");
  });
});
