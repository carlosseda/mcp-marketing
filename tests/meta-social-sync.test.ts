import { describe, expect, it } from 'vitest';
import { FacebookSyncSource, MetaAdsSyncSource } from '../src/warehouse/sync/meta-social-sources.js';
import type { MetaRecord } from '../src/connectors/meta/meta-connector.js';
const now = () => new Date('2026-11-25T09:00:00Z');
const window = { from: '2026-11-18', to: '2026-11-24' };
function facebook() {
  return { facebookPageId: '123',
    async facebookAccount(): Promise<MetaRecord> { return { id: '123', name: 'Example Page', followers_count: 1 }; },
    async facebookPosts(): Promise<{ items: MetaRecord[]; truncated: boolean }> { return { truncated: false, items: [{ id: '123_456', created_time: '2024-02-14T08:00:00+0000', message: 'Original post' }] }; },
  };
}
function advertising() {
  const calls: unknown[][] = [];
  return { descriptor: { accountId: 'act_123' }, calls,
    async account(): Promise<MetaRecord> { return { id: 'act_123', account_status: 1, currency: 'CAD', timezone_name: 'America/Toronto' }; },
    async entities(kind?: string, activeOnly?: boolean): Promise<{ rows: MetaRecord[]; truncated: boolean }> { calls.push([kind, activeOnly]); return { rows: [], truncated: false }; },
    async insights(): Promise<{ rows: MetaRecord[]; truncated: boolean }> { return { rows: [], truncated: false }; },
  };
}
const insight = { account_id: '123', campaign_id: '456', publisher_platform: 'instagram', date_start: '2026-11-18', date_stop: '2026-11-18', account_currency: 'CAD', spend: '0.10', impressions: '9007199254740993' };
describe('Facebook warehouse snapshots', () => {
  it('uses the actual observation date and retains historical publication dates without inventing engagement counters', async () => {
    const batches = await new FacebookSyncSource(facebook(), now).fetch(window);
    expect(batches.map(batch => batch.window)).toEqual([{ from: '2026-11-25', to: '2026-11-25' }, { from: '2026-11-25', to: '2026-11-25' }]);
    expect(batches[0]!.rows[0]!.fan_count).toBeNull();
    expect(batches[1]!.rows[0]).toMatchObject({ snapshot_date: '2026-11-25', published_at: '2024-02-14T08:00:00.000Z', post_id: '123_456' });
    expect(batches[1]!.rows[0]).not.toHaveProperty('likes');
  });
  it('refuses incomplete snapshots, wrong identities and future publications', async () => {
    const truncated = facebook(); truncated.facebookPosts = async () => ({ items: [], truncated: true });
    await expect(new FacebookSyncSource(truncated, now).fetch(window)).rejects.toThrow(/truncated/);
    const wrong = facebook(); wrong.facebookPageId = '999';
    await expect(new FacebookSyncSource(wrong, now).fetch(window)).rejects.toThrow(/Page/);
    const future = facebook(); future.facebookPosts = async () => ({ truncated: false, items: [{ id: '123_456', created_time: '2026-11-26T00:00:00Z' }] });
    await expect(new FacebookSyncSource(future, now).fetch(window)).rejects.toThrow(/future/);
  });
});
describe('Meta advertising warehouse', () => {
  it('records a successful empty account without fabricating daily zero spend or campaigns', async () => {
    const connector = advertising();
    const batches = await new MetaAdsSyncSource(connector, now).fetch(window);
    expect(connector.calls).toEqual([['campaigns', false]]);
    expect(batches[0]!.rows[0]).toMatchObject({ campaigns_returned: 0, insight_rows_returned: 0, report_from: window.from, report_to: window.to });
    expect(batches[1]!.rows).toEqual([]);
    expect(batches[2]!.rows).toEqual([]);
  });
  it('preserves exact spend, large counters and account-local day boundaries; absent metrics stay null', async () => {
    const connector = advertising(); connector.insights = async () => ({ truncated: false, rows: [insight] });
    const row = (await new MetaAdsSyncSource(connector, now).fetch(window))[2]!.rows[0]!;
    expect(row).toMatchObject({ date: '2026-11-18', account_timezone: 'America/Toronto', currency: 'CAD', spend: '0.10', impressions: '9007199254740993', clicks: null, reach: null });
  });
  it('keeps platform breakdowns distinct and rejects duplicate daily keys', async () => {
    const connector = advertising(); connector.insights = async () => ({ truncated: false, rows: [insight, { ...insight, publisher_platform: 'facebook' }] });
    expect((await new MetaAdsSyncSource(connector, now).fetch(window))[2]!.rows).toHaveLength(2);
    connector.insights = async () => ({ truncated: false, rows: [insight, insight] });
    await expect(new MetaAdsSyncSource(connector, now).fetch(window)).rejects.toThrow(/Duplicate/);
  });
  it('rejects partial reports and wrong accounts before producing a replacement batch', async () => {
    const connector = advertising(); connector.insights = async () => ({ truncated: true, rows: [] });
    await expect(new MetaAdsSyncSource(connector, now).fetch(window)).rejects.toThrow(/truncated/);
    connector.insights = async () => ({ truncated: false, rows: [{ ...insight, account_id: '999' }] });
    await expect(new MetaAdsSyncSource(connector, now).fetch(window)).rejects.toThrow(/account/);
  });
  it('rejects mixed currencies, multi-day records and malformed spend instead of coercing them to zero', async () => {
    for (const row of [{ ...insight, account_currency: 'USD' }, { ...insight, date_stop: '2026-11-19' }, { ...insight, spend: 'unknown' }]) {
      const connector = advertising(); connector.insights = async () => ({ truncated: false, rows: [row] });
      await expect(new MetaAdsSyncSource(connector, now).fetch(window)).rejects.toThrow();
    }
  });
});
