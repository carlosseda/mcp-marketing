import { describe, expect, it } from "vitest";
import { loadHealth, warehouseQueries } from "../src/diagnostics/warehouse-report.js";

const now = new Date("2026-11-25T12:00:00Z");
describe("warehouse load health", () => {
  it("keeps a latest error visible despite an older successful cursor", () => {
    expect(loadHealth({ status: "error", last_success_cursor: "2026-11-24" }, now)).toContain("Error");
  });
  it("distinguishes missing, active and abandoned lifecycle runs", () => {
    expect(loadHealth({}, now)).toContain("Sin ejecuciones");
    expect(loadHealth({ status: "running", started_at: "2026-11-25T11:50:00Z" }, now)).toBe("En ejecución");
    expect(loadHealth({ status: "running", started_at: "2026-11-24T10:00:00Z" }, now)).toContain("Revisar");
    expect(loadHealth({ status: "running" }, now)).toContain("Revisar");
  });
  it("requires both a recent finish and a completed cursor, including zero-row loads", () => {
    const row = { status: "success", finished_at: "2026-11-25T10:00:00Z", cursor_end: "2026-11-24", rows_written: 0 };
    expect(loadHealth(row, now)).toBe("Al día");
    expect(loadHealth({ ...row, cursor_end: "2026-11-23" }, now)).toContain("Pendiente");
    expect(loadHealth({ ...row, finished_at: "2026-11-22T10:00:00Z" }, now)).toContain("Pendiente");
  });
  it("rejects identifiers that could escape the fixed reporting dataset", () => {
    expect(() => warehouseQueries("x`; SELECT 1", "marketing")).toThrow();
    expect(() => warehouseQueries("example-project", "marketing.other")).toThrow();
  });
});
