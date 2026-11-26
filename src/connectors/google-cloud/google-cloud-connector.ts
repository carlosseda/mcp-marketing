import { google } from "googleapis";
import type { AppConfig } from "../../config/env.js";
import { ConnectorNotConfiguredError } from "../errors.js";
import type { Connector, ConnectorDescriptor } from "../types.js";

type CloudRecord = Record<string, unknown>;
const record = (value: unknown): value is CloudRecord => value !== null && typeof value === "object" && !Array.isArray(value);
export type CloudService = { name: string; service_name: string; title: string | null; state: string };
export interface GoogleCloudAdapter {
  get(request: { projectNumber: string; serviceName?: string; pageToken?: string; pageSize?: number; enabledOnly?: boolean; timeoutMs: number }): Promise<CloudRecord>;
}
export class GoogleServiceUsageAdapter implements GoogleCloudAdapter {
  readonly #auth: InstanceType<typeof google.auth.GoogleAuth>;
  constructor(options: { keyFilename?: string } = {}) {
    this.#auth = new google.auth.GoogleAuth({ ...options, scopes: ["https://www.googleapis.com/auth/cloud-platform.read-only"] });
  }
  async get(request: Parameters<GoogleCloudAdapter["get"]>[0]): Promise<CloudRecord> {
    if (!/^[1-9][0-9]*$/.test(request.projectNumber) || (request.serviceName && !/^[a-z0-9][a-z0-9.-]*\.googleapis\.com$/.test(request.serviceName))) throw new Error("Invalid Google Cloud resource");
    const url = `https://serviceusage.googleapis.com/v1/projects/${request.projectNumber}/services${request.serviceName ? "/" + request.serviceName : ""}`;
    try {
      const client = await this.#auth.getClient();
      const { data } = await client.request<CloudRecord>({ url, method: "GET", timeout: request.timeoutMs, maxRedirects: 0,
        ...(!request.serviceName ? { params: { pageSize: request.pageSize, ...(request.pageToken ? { pageToken: request.pageToken } : {}), ...(request.enabledOnly ? { filter: "state:ENABLED" } : {}) } } : {}) });
      if (!record(data)) throw new Error("Invalid service usage payload");
      return data;
    } catch (error) {
      const response = record(error) && record(error.response) ? error.response : {};
      const status = typeof response.status === "number" ? response.status : null;
      throw new Error(status === 403 ? "Google Cloud read access denied (403). Grant roles/serviceusage.serviceUsageViewer on the configured project." :
        status === 401 ? "Google Cloud credentials rejected (401). Check the configured read identity." : "Google Cloud service query failed or timed out" + (status ? ` (${status})` : ""));
    }
  }
}
export class GoogleCloudConnector implements Connector {
  readonly descriptor: ConnectorDescriptor;
  readonly #projectId: string | undefined;
  readonly #projectNumber: string | undefined;
  readonly #adapter: GoogleCloudAdapter | undefined;
  readonly #timeout: number;
  constructor(options: { config: AppConfig; adapter?: GoogleCloudAdapter }) {
    this.#projectId = options.config.GOOGLE_CLOUD_PROJECT;
    this.#projectNumber = options.config.GOOGLE_CLOUD_PROJECT_NUMBER;
    this.#adapter = options.adapter;
    this.#timeout = options.config.GOOGLE_CLOUD_TIMEOUT_MS;
    this.descriptor = { provider: "google_cloud", status: this.#projectId && this.#projectNumber && this.#adapter ? "configured" : "not_configured",
      permissions: ["serviceusage.services.list", "serviceusage.services.get"],
      ...(this.#projectId ? { accountId: this.#projectId } : {}), accountName: options.config.TENANT_NAME };
  }
  #client() {
    if (!this.#projectId || !this.#projectNumber || !this.#adapter) throw new ConnectorNotConfiguredError("google_cloud");
    return { projectId: this.#projectId, projectNumber: this.#projectNumber, adapter: this.#adapter };
  }
  #service(value: unknown): CloudService {
    const { projectNumber } = this.#client();
    if (!record(value) || typeof value.name !== "string" || !value.name.startsWith(`projects/${projectNumber}/services/`) || !record(value.config) ||
      typeof value.config.name !== "string" || value.name !== `projects/${projectNumber}/services/${value.config.name}` ||
      !/^[a-z0-9][a-z0-9.-]*\.googleapis\.com$/.test(value.config.name) || typeof value.state !== "string" || !["ENABLED", "DISABLED", "STATE_UNSPECIFIED"].includes(value.state)) throw new Error("Unexpected Google Cloud service or project in response");
    return { name: value.name, service_name: value.config.name, title: typeof value.config.title === "string" ? value.config.title : null, state: value.state };
  }
  #identity() {
    const { projectId, projectNumber } = this.#client();
    return { project_id: projectId, project_number: projectNumber, checked_at: new Date().toISOString(),
      access_note: "API state does not confirm access to Analytics properties, Search Console sites or Business Profile allowlisting." };
  }
  async services(maxRows = 100, enabledOnly = true) {
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 500) throw new Error("Cloud service row limit must be 1-500");
    const { adapter, projectNumber } = this.#client();
    const services: CloudService[] = [], seen = new Set<string>(), names = new Set<string>();
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await adapter.get({ projectNumber, pageSize: Math.min(200, maxRows - services.length), enabledOnly,
        ...(pageToken ? { pageToken } : {}), timeoutMs: this.#timeout });
      if (result.services !== undefined && !Array.isArray(result.services)) throw new Error("Invalid Google Cloud service list");
      for (const value of (result.services ?? []) as unknown[]) {
        const service = this.#service(value);
        if (enabledOnly && service.state !== "ENABLED") throw new Error("Unexpected disabled service in enabled-only response");
        if (names.has(service.name)) throw new Error("Duplicate Google Cloud service; result incomplete");
        names.add(service.name); services.push(service);
      }
      const next = typeof result.nextPageToken === "string" ? result.nextPageToken : "";
      if (!next || services.length >= maxRows) return { ...this.#identity(), services: services.slice(0, maxRows), truncated: Boolean(next) || services.length > maxRows };
      if (seen.has(next)) throw new Error("Google Cloud pagination did not advance; result incomplete");
      seen.add(next); pageToken = next;
    }
    return { ...this.#identity(), services: services.slice(0, maxRows), truncated: true };
  }
  async service(serviceName: string) {
    if (!/^[a-z0-9][a-z0-9.-]*\.googleapis\.com$/.test(serviceName)) throw new Error("Invalid Google Cloud API name");
    const { adapter, projectNumber } = this.#client();
    const service = this.#service(await adapter.get({ projectNumber, serviceName, timeoutMs: this.#timeout }));
    if (service.service_name !== serviceName) throw new Error("Unexpected Google Cloud API in response");
    return { ...this.#identity(), service };
  }
  async healthCheck(): Promise<{ ok: boolean; message?: string }> {
    if (this.descriptor.status !== "configured") return { ok: false, message: "Google Cloud project ID, number and read identity are required" };
    try { await this.services(1); return { ok: true }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Google Cloud unavailable" }; }
  }
}
