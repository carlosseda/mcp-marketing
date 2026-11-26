import { describe, expect, it } from "vitest";
import { weeklyInsights, managementRequests, consultationRequests, inboxRequests } from "../src/diagnostics/sheets-management.js";
import type { ExportReport } from "../src/diagnostics/sheets-export.js";
function report(): ExportReport {
  return { generatedAt: "2026-11-26T10:00:00Z", period: { from: "2026-11-19", to: "2026-11-25" }, results: { weekly: { available: true, rows: [
    { fuente: "Instagram", metrica: "Visualizaciones", desde: "2026-11-12", dias_con_valor: 7, total: 10 },
    { fuente: "Instagram", metrica: "Visualizaciones", desde: "2026-11-19", dias_con_valor: 7, total: 15 },
  ] } } };
}
describe("operational marketing report", () => {
  it("compares consecutive complete weeks and preserves missing versus zero", () => {
    expect(weeklyInsights(report())[0]).toMatchObject({ difference: 5, ratio: 0.5, complete: true });
    const input = report(); input.results.weekly!.rows[0]!.total = 0;
    expect(weeklyInsights(input)[0]).toMatchObject({ difference: 15, ratio: null, complete: true });
    input.results.weekly!.rows[1]!.dias_con_valor = 6;
    expect(weeklyInsights(input)[0]).toMatchObject({ actual: null, difference: null, ratio: null, complete: false });
  });
  it("uses actual source references and does not equate unavailable ad clicks with zero", () => {
    const input = report();
    const requests = managementRequests(input, [["Instagram", "Visualizaciones", "2026-11-12"], ["Instagram", "Visualizaciones", "2026-11-19"]], 5);
    const serialized = JSON.stringify(requests);
    expect(serialized).toContain("='MCP_REDES'!F2");
    expect(serialized).toContain("No disponible"); expect(serialized).toContain("no se interpreta como cero clics");
  });
  it("refreshes only the registry's top nine rows and preserves all manual records", () => {
    const requests = consultationRequests(5, false);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.updateCells!.range!.endRowIndex).toBe(9);
    expect(JSON.stringify(requests)).not.toContain("delete");
  });
  it("keeps existing mail rows on a failed read, but clears stale trailing rows on success", () => {
    const input = report();
    let requests = inboxRequests(input, 5);
    expect(requests.find(request => request.updateCells)!.updateCells!.range!.endRowIndex).toBe(4);
    input.results.email = { available: true, rows: [{ reference: "imap:1:1", received_at: "2026-11-26T09:00:00Z", subject: "=untrusted" }] };
    requests = inboxRequests(input, 5);
    expect(requests.find(request => request.updateCells)!.updateCells!.range!.endRowIndex).toBe(204);
    expect(JSON.stringify(requests)).toContain('"stringValue":"=untrusted"');
  });
});
