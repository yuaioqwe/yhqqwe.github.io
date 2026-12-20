import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * 最小依赖的 Langfuse 接入（OTLP/HTTP）。
 * Langfuse 旧版 /api/public/ingestion 已停止接收 trace/observation，改为
 * POST {baseUrl}/api/public/otel/v1/traces，Basic Auth + x-langfuse-ingestion-version: 4。
 * 未配置 Key 或远程发送失败时，本地 JSONL 仍保留一份可直接回查的调用记录。
 */
export interface LangfuseTraceInput {
  traceId: string;
  name?: string;
  sessionId?: string;
  userId?: string;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  startTime?: Date;
  endTime?: Date;
}

export interface LangfuseStatus {
  mode: "remote" | "local";
  host?: string;
  localFile: string;
}

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function otlpValue(value: unknown): Record<string, unknown> {
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map((v) => otlpValue(v)) } };
  return { stringValue: typeof value === "string" ? value : JSON.stringify(value) };
}

function attr(key: string, value: unknown) {
  return { key, value: otlpValue(value) };
}

function traceIdHex(id: string): string {
  const raw = id.replace(/-/g, "").toLowerCase();
  return (raw + "0".repeat(32)).slice(0, 32);
}

export function langfuseStatus(): LangfuseStatus {
  const host = env("LANGFUSE_HOST") ?? env("LANGFUSE_BASE_URL");
  const publicKey = env("LANGFUSE_PUBLIC_KEY");
  const secretKey = env("LANGFUSE_SECRET_KEY");
  return {
    mode: host && publicKey && secretKey ? "remote" : "local",
    ...(host ? { host } : {}),
    localFile: env("LANGFUSE_LOCAL_FILE") ?? path.join("data", "langfuse-events.jsonl"),
  };
}

export function buildOtlpPayload(input: LangfuseTraceInput): Record<string, unknown> {
  const end = input.endTime ?? new Date();
  const start = input.startTime ?? end;
  const metadata = input.metadata ?? {};
  const attrs: Record<string, unknown>[] = [
    attr("langfuse.trace.name", input.name ?? "triage-agent"),
    attr("langfuse.session.id", input.sessionId ?? ""),
    attr("langfuse.user.id", input.userId ?? ""),
    attr("langfuse.trace.input", input.input ?? {}),
    attr("langfuse.observation.input", input.input ?? {}),
    attr("langfuse.trace.output", input.output ?? {}),
    attr("langfuse.observation.output", input.output ?? {}),
  ];
  if (typeof metadata.build === "string") attrs.push(attr("langfuse.release", metadata.build));
  for (const [k, v] of Object.entries(metadata)) {
    attrs.push(attr(`langfuse.trace.metadata.${k}`, v));
  }
  return {
    resourceSpans: [{
      resource: { attributes: [attr("service.name", "triage-agent")] },
      scopeSpans: [{
        scope: { name: "triage-agent", version: "1.0.0" },
        spans: [{
          traceId: traceIdHex(input.traceId),
          spanId: randomUUID().replace(/-/g, "").slice(0, 16),
          name: input.name ?? "triage-agent",
          kind: 1,
          startTimeUnixNano: String(start.getTime() * 1_000_000),
          endTimeUnixNano: String(end.getTime() * 1_000_000),
          attributes: attrs,
          status: { code: 1 },
        }],
      }],
    }],
  };
}

/** 兼容旧测试命名：返回本次写入本地的事件。 */
export function buildLangfuseEvents(input: LangfuseTraceInput): Record<string, unknown>[] {
  const end = input.endTime ?? new Date();
  return [{
    type: "trace",
    timestamp: end.toISOString(),
    body: {
      id: input.traceId,
      name: input.name ?? "triage-agent",
      sessionId: input.sessionId,
      userId: input.userId,
      input: input.input ?? null,
      output: input.output ?? null,
      metadata: input.metadata ?? {},
      startTime: (input.startTime ?? end).toISOString(),
      endTime: end.toISOString(),
    },
  }];
}

export async function recordLangfuseTrace(input: LangfuseTraceInput): Promise<LangfuseStatus> {
  const status = langfuseStatus();
  await mkdir(path.dirname(status.localFile), { recursive: true });
  for (const event of buildLangfuseEvents(input)) {
    await appendFile(status.localFile, `${JSON.stringify(event)}\n`, "utf-8");
  }
  if (status.mode === "remote" && status.host) {
    const publicKey = env("LANGFUSE_PUBLIC_KEY") ?? "";
    const secretKey = env("LANGFUSE_SECRET_KEY") ?? "";
    const auth = Buffer.from(`${publicKey}:${secretKey}`).toString("base64");
    try {
      const r = await fetch(`${status.host.replace(/\/+$/, "")}/api/public/otel/v1/traces`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Basic ${auth}`,
          "x-langfuse-ingestion-version": "4",
        },
        body: JSON.stringify(buildOtlpPayload(input)),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        await appendFile(status.localFile, `${JSON.stringify({ type: "delivery-error", at: new Date().toISOString(), status: r.status, body: body.slice(0, 300) })}\n`, "utf-8");
      }
    } catch (error) {
      await appendFile(status.localFile, `${JSON.stringify({ type: "delivery-error", at: new Date().toISOString(), error: (error as Error).message })}\n`, "utf-8");
    }
  }
  return status;
}
