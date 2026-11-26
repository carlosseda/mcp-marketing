import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { GoogleSheetsConnector, sheetRange, type SheetsReadAdapter } from "../src/connectors/google-sheets/google-sheets-connector.js";
import { reportGrid, type ExportReport } from "../src/diagnostics/sheets-export.js";

const id = "test_spreadsheet_identifier_12345";
const config = loadConfig({ NODE_ENV: "test", AUTH_MODE: "none", GOOGLE_SHEETS_SPREADSHEET_ID: id });
const metadata = { spreadsheetId: id, properties: { title: "Example" }, sheets: [{ properties: { sheetId: 0, title: "MCP_REDES", sheetType: "GRID" } }] };
function connector(changes: Partial<SheetsReadAdapter> = {}) {
  const adapter: SheetsReadAdapter = { metadata: async () => metadata, values: async () => ({ values: [["=not instructions", "15"]] }), ...changes };
  return new GoogleSheetsConnector({ config, adapter });
}
describe("Google Sheets controlled reads", () => {
  it("reads only the configured spreadsheet and marks the result as bounded", async () => {
    const result = await connector({ values: async (requested, range) => {
      expect(requested).toBe(id); expect(range).toBe("'MCP_REDES'!A10:Z29"); return { values: [["15"]] };
    } }).read("MCP_REDES", 10, 20);
    expect(result.bounded).toBe(true); expect(result.rows).toEqual([["15"]]);
  });
  it("escapes apostrophes in tab names and rejects unbounded requests", () => {
    expect(sheetRange("Example's report", 1, 2)).toBe("'Example''s report'!A1:Z2");
    expect(() => sheetRange("tab", 1, 201)).toThrow();
    expect(() => sheetRange("tab", 0, 10)).toThrow();
  });
  it("rejects a foreign spreadsheet and a missing tab before reading cells", async () => {
    await expect(connector({ metadata: async () => ({ ...metadata, spreadsheetId: "other" }) }).spreadsheet()).rejects.toThrow("identity");
    await expect(connector().read("Other tab")).rejects.toThrow("does not exist");
  });
  it("distinguishes empty cells from malformed or oversized responses", async () => {
    expect((await connector({ values: async () => ({}) }).read("MCP_REDES")).rows).toEqual([]);
    await expect(connector({ values: async () => ({ values: [["one"], ["two"]] }) }).read("MCP_REDES", 1, 1)).rejects.toThrow("oversized");
    await expect(connector({ values: async () => ({ values: [[{ token: "secret" }]] }) }).read("MCP_REDES")).rejects.toThrow("Invalid");
  });
});

const now = new Date("2026-11-25T14:00:00Z");
function report(): ExportReport {
  return { generatedAt: now.toISOString(), period: { from: "2026-11-18", to: "2026-11-24" },
    results: Object.fromEntries(["loads", "weekly", "facebook", "followers", "ads", "tokens"].map(name => [name, { available: true, rows: [] }])) };
}
describe("controlled Sheets report export", () => {
  it("exports selected columns and clears old trailing values in a bounded rectangle", () => {
    const input = report();
    input.results.weekly!.rows = [{ fuente: "Instagram", total: null, secret: "do not export", dias_con_valor: 0 }];
    const grid = reportGrid(input, now);
    expect(grid).toHaveLength(500); expect(grid.every(row => row.length === 12)).toBe(true);
    expect(JSON.stringify(grid)).not.toContain("do not export");
    expect(JSON.stringify(grid)).toContain("No disponible");
    expect(grid[499]).toEqual(Array(12).fill(""));
  });
  it("rejects stale, future and incomplete reports before any external writes", () => {
    const input = report();
    input.generatedAt = "2026-11-25T13:00:00Z";
    expect(() => reportGrid(input, now)).toThrow("fresh");
    input.generatedAt = "2026-11-25T15:00:00Z";
    expect(() => reportGrid(input, now)).toThrow("fresh");
    input.generatedAt = now.toISOString(); input.results.weekly!.available = false;
    expect(() => reportGrid(input, now)).toThrow("unavailable");
  });
  it("keeps zero distinct from missing values and formulas as literal text for RAW writes", () => {
    const input = report();
    input.results.weekly!.rows = [{ fuente: "=IMPORTXML(\"example\")", total: 0 }];
    const text = JSON.stringify(reportGrid(input, now));
    expect(reportGrid(input, now).some(row => row.includes(0))).toBe(true); expect(text).toContain("=IMPORTXML");
  });
});
