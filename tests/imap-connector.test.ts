import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { EmailImapConnector, ImapReadAdapter } from "../src/connectors/email/imap-connector.js";

const state = vi.hoisted(() => ({ options: {} as Record<string, unknown>, readOnly: true, fail: false, query: {} as Record<string, unknown>, fetchedQuery: {} as Record<string, unknown>, lockOptions: {} as Record<string, unknown>, uids: [1, 2], released: false, loggedOut: false }));
vi.mock("imapflow", () => ({ ImapFlow: class {
  mailbox = { readOnly: state.readOnly, uidValidity: 123n };
  constructor(options: Record<string, unknown>) { state.options = options; }
  on() {}
  async connect() { if (state.fail) throw new Error("secret-password: provider raw auth error"); }
  async getMailboxLock(_name: string, options: Record<string, unknown>) { state.lockOptions = options; return { release() { state.released = true; } }; }
  async search(query: Record<string, unknown>) { state.query = query; return state.uids; }
  async fetchAll(uids: number[], query: Record<string, unknown>) {
    state.fetchedQuery = query;
    return uids.map(uid => ({ uid, internalDate: new Date(uid === 1 ? "2026-11-18T23:30:00Z" : "2026-11-19T10:00:00Z"), envelope: { subject: "Formulario de contacto", from: [{ address: "customer@example.test" }] }, flags: new Set(["\\Seen"]) }));
  }
  close() {}
  async logout() { state.loggedOut = true; }
} }));
beforeEach(() => { Object.assign(state, { readOnly: true, fail: false, uids: [1, 2], released: false, loggedOut: false }); });
const settings = { host: "imap.example.test", user: "inbox@example.test", pass: "secret-password" };
const config = () => loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", EMAIL_IMAP_HOST: settings.host, EMAIL_IMAP_USER: settings.user, EMAIL_IMAP_PASSWORD: settings.pass });

describe("read-only inbox metadata", () => {
  it("uses verified TLS, EXAMINE and metadata-only FETCH, filtering server date boundaries in UTC", async () => {
    const result = await new ImapReadAdapter(settings).read({ from: "2026-11-19", to: "2026-11-19", maxRows: 100 });
    expect(state.options.secure).toBe(true); expect(state.options.port).toBe(993);
    expect(state.options.logger).toBe(false); expect(state.options.tls).toMatchObject({ rejectUnauthorized: true });
    expect(state.lockOptions).toEqual({ readOnly: true });
    expect(state.fetchedQuery).toEqual({ uid: true, envelope: true, internalDate: true, flags: true });
    expect(result.matching_count).toBe(1); expect(result.messages[0]!.reference).toBe("imap:123:2");
    expect(result.messages[0]!.seen).toBe(true); expect(state.released && state.loggedOut).toBe(true);
  });
  it("refuses a writable mailbox and redacts provider errors", async () => {
    state.readOnly = false;
    await expect(new ImapReadAdapter(settings).read({ from: "2026-11-19", to: "2026-11-19", maxRows: 100 })).rejects.toThrow("Email read failed");
    state.fail = true;
    const connector = new EmailImapConnector({ config: config(), adapter: new ImapReadAdapter(settings) });
    await expect(connector.messages({ from: "2026-11-19", to: "2026-11-19", maxRows: 100 })).rejects.toThrow("Cannot read the configured email inbox");
  });
  it("distinguishes a verified empty inbox and a bounded returned subset", async () => {
    state.uids = [];
    expect((await new ImapReadAdapter(settings).read({ from: "2026-11-18", to: "2026-11-19", maxRows: 100 })).matching_count).toBe(0);
    state.uids = [1, 2];
    const result = await new ImapReadAdapter(settings).read({ from: "2026-11-18", to: "2026-11-19", maxRows: 1 });
    expect(result.messages).toHaveLength(1); expect(result.matching_count).toBe(2); expect(result.truncated).toBe(true);
  });
  it("rejects oversized date windows and row limits before connecting, and never exposes the password", async () => {
    const connector = new EmailImapConnector({ config: config(), adapter: new ImapReadAdapter(settings) });
    await expect(connector.messages({ from: "2026-01-01", to: "2026-11-19", maxRows: 100 })).rejects.toThrow("31 days");
    await expect(connector.messages({ from: "2026-11-19", to: "2026-11-19", maxRows: 201 })).rejects.toThrow("max_rows");
    expect(JSON.stringify(connector.descriptor)).not.toContain(settings.pass);
  });
});
