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

    const unconfiguredApp = buildApp(placeholderAdapters);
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

    const app = buildApp(adapters);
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
});
