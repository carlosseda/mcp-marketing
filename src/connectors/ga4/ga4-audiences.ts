import { google, type analyticsadmin_v1alpha } from "googleapis";

export type Audience = analyticsadmin_v1alpha.Schema$GoogleAnalyticsAdminV1alphaAudience;
export interface Ga4AudienceAdapter {
  list(parent: string, pageSize: number, pageToken?: string): Promise<{ audiences: Audience[]; nextPageToken?: string }>;
  get(name: string): Promise<Audience>;
  create(parent: string, audience: Audience): Promise<Audience>;
}

export class GoogleGa4AudienceAdapter implements Ga4AudienceAdapter {
  readonly #api;
  readonly #timeout: number;
  constructor(options: { keyFilename?: string; writeEnabled: boolean; timeoutMs: number }) {
    const auth = new google.auth.GoogleAuth({
      ...(options.keyFilename ? { keyFile: options.keyFilename } : {}),
      scopes: [`https://www.googleapis.com/auth/analytics.${options.writeEnabled ? "edit" : "readonly"}`],
    });
    this.#api = google.analyticsadmin({ version: "v1alpha", auth });
    this.#timeout = options.timeoutMs;
  }
  async list(parent: string, pageSize: number, pageToken?: string) {
    const { data } = await this.#api.properties.audiences.list({ parent, pageSize, ...(pageToken ? { pageToken } : {}) }, { timeout: this.#timeout });
    return { audiences: data.audiences ?? [], ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}) };
  }
  async get(name: string) {
    const { data } = await this.#api.properties.audiences.get({ name }, { timeout: this.#timeout });
    return data;
  }
  async create(parent: string, audience: Audience) {
    // A timeout may mean the audience was created. Never retry a creation automatically.
    const { data } = await this.#api.properties.audiences.create({ parent, requestBody: audience }, { timeout: this.#timeout, retry: false });
    return data;
  }
}
