import { describe, expect, it } from 'vitest';
import { GoogleBigQueryLoadWarehouseWriter, type WarehouseLoadAdapter } from '../src/warehouse/sync/bigquery-load-writer.js';
import type { WarehouseBatch, WarehouseRow, SyncRun } from '../src/warehouse/sync/types.js';
class Loads implements WarehouseLoadAdapter {
  stored = new Map<string, WarehouseRow[]>();
  calls: string[] = [];
  fail: string | undefined;
  async load(table: string, rows: readonly WarehouseRow[], disposition: 'WRITE_APPEND' | 'WRITE_TRUNCATE') {
    if (table === this.fail) throw new Error('simulated upload failure');
    this.calls.push(table);
    this.stored.set(table, disposition === 'WRITE_APPEND' ? [...(this.stored.get(table) ?? []), ...rows] : [...rows]);
  }
  async deletePartition(table: string) { this.calls.push(table); this.stored.delete(table); }
}
const window = { from: '2026-11-18', to: '2026-11-19' };
const batch: WarehouseBatch = { table: 'meta_account_daily', partitionColumn: 'date',
  columns: [{ name: 'date', type: 'DATE' }, { name: 'value', type: 'INT64' }],
  rows: [{ date: '2026-11-18', value: 4 }, { date: '2026-11-19', value: 9 }] };
function fixture() {
  const loads = new Loads();
  const writer = new GoogleBigQueryLoadWarehouseWriter({ projectId: 'test-project', datasetId: 'marketing', location: 'EU', maximumBytesBilled: 1000000, timeoutMs: 30000, loadAdapter: loads });
  return { loads, writer };
}
describe('sandbox batch warehouse writer', () => {
  it('replaces only selected daily partitions and remains idempotent on a repeated run', async () => {
    const { loads, writer } = fixture();
    loads.stored.set('meta_account_daily$20261117', [{ date: '2026-11-17', value: 99 }]);
    await writer.replaceWindow(batch, window);
    await writer.replaceWindow(batch, window);
    expect(loads.stored.get('meta_account_daily$20261118')).toEqual([batch.rows[0]]);
    expect(loads.stored.get('meta_account_daily$20261119')).toEqual([batch.rows[1]]);
    expect(loads.stored.get('meta_account_daily$20261117')).toHaveLength(1);
  });
  it('clears empty days through partition deletion and never addresses a whole table', async () => {
    const { loads, writer } = fixture();
    loads.stored.set('meta_account_daily$20261118', [batch.rows[0]!]);
    await writer.replaceWindow({ ...batch, rows: [] }, window);
    expect(loads.calls).toEqual(['meta_account_daily$20261118', 'meta_account_daily$20261119']);
    expect(loads.stored.size).toBe(0);
  });
  it('rejects out-of-window dates, malformed rows and identifiers before any mutation', async () => {
    const { loads, writer } = fixture();
    await expect(writer.replaceWindow({ ...batch, rows: [batch.rows[0]!, { date: '2026-11-20', value: 1 }] }, window)).rejects.toThrow(/outside/);
    await expect(writer.replaceWindow({ ...batch, rows: [{ date: '2026-11-18' }] }, window)).rejects.toThrow(/missing/);
    await expect(writer.replaceWindow({ ...batch, table: 'table$20261118' }, window)).rejects.toThrow(/identifier/);
    await expect(writer.replaceWindow(batch, { ...window, from: '2026-02-30' })).rejects.toThrow(/window/);
    expect(loads.calls).toEqual([]);
  });
  it('can safely repeat a partially completed window after an upload failure', async () => {
    const { loads, writer } = fixture();
    loads.fail = 'meta_account_daily$20261119';
    await expect(writer.replaceWindow(batch, window)).rejects.toThrow(/upload/);
    loads.fail = undefined;
    await writer.replaceWindow(batch, window);
    expect([...loads.stored.values()].flat()).toEqual(batch.rows);
  });
  it('appends run lifecycle events and redacts credentials from failures', async () => {
    const { loads, writer } = fixture();
    const run: SyncRun = { syncId: 'run-1', provider: 'meta', startedAt: '2026-11-25T09:00:00Z', window };
    await writer.startRun(run);
    await writer.finishRun(run, { status: 'error', rowsRead: 2, rowsWritten: 0, error: 'Bearer private-token' });
    const logs = loads.stored.get('sync_log')!;
    expect(logs.map(row => row.status)).toEqual(['running', 'error']);
    expect(logs[0]?.finished_at).toBeNull();
    expect(logs[1]?.finished_at).toBeTypeOf('string');
    expect(JSON.stringify(logs)).not.toContain('private-token');
  });
});
