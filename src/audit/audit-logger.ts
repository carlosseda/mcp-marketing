import { createHash, randomUUID } from "node:crypto";

export type AuditStatus = "success" | "error";

export type AuditRecord = {
  timestamp: string;
  requestId: string;
  tool: string;
  argumentsHash: string;
  provider: string;
  durationMs: number;
  status: AuditStatus;
  rowsReturned?: number;
  initiatedBy: string;
  errorCode?: string;
};

export interface AuditSink {
  write(record: AuditRecord): void | Promise<void>;
}

export class JsonConsoleAuditSink implements AuditSink {
  write(record: AuditRecord): void {
    process.stdout.write(`${JSON.stringify({ type: "audit", ...record })}\n`);
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hashArguments(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args)).digest("hex");
}

export async function audited<T>(options: {
  sink: AuditSink;
  tool: string;
  args: unknown;
  provider: string;
  initiatedBy?: string;
  rowsReturned?: (result: T) => number | undefined;
  execute: () => Promise<T>;
}): Promise<T> {
  const started = performance.now();
  const requestId = randomUUID();
  const base = {
    timestamp: new Date().toISOString(),
    requestId,
    tool: options.tool,
    argumentsHash: hashArguments(options.args),
    provider: options.provider,
    initiatedBy: options.initiatedBy ?? "authenticated-mcp-client",
  };

  try {
    const result = await options.execute();
    const rowsReturned = options.rowsReturned?.(result);
    await options.sink.write({
      ...base,
      durationMs: Math.round(performance.now() - started),
      status: "success",
      ...(rowsReturned === undefined ? {} : { rowsReturned }),
    });
    return result;
  } catch (error) {
    await options.sink.write({
      ...base,
      durationMs: Math.round(performance.now() - started),
      status: "error",
      errorCode: error instanceof Error ? error.name : "UnknownError",
    });
    throw error;
  }
}

