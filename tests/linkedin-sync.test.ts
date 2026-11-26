import { describe, expect, it } from 'vitest';
import { LinkedInCompanySyncSource, LinkedInMemberSyncSource } from '../src/warehouse/sync/linkedin-sources.js';
const window = { from: '2026-11-18', to: '2026-11-19' };
const now = () => new Date('2026-11-25T09:00:00Z');
const timeRange = { start: Date.parse('2026-11-18T00:00:00Z'), end: Date.parse('2026-11-19T00:00:00Z') };
const dateRange = { start: { year: 2026, month: 11, day: 18 }, end: { year: 2026, month: 11, day: 19 } };
function company() {
  return { descriptor: { accountId: '123' },
    async statistics(kind: 'content' | 'followers' | 'page') { return { truncated: false, rows: [{ organizationalEntity: 'urn:li:organization:123', timeRange, ...(kind === 'followers' ? { followerGains: { organicFollowerGain: 2 } } : {}) }] }; },
    async posts() { return { truncated: false, rows: [{ id: 'urn:li:share:555', author: 'urn:li:organization:123', publishedAt: Date.parse('2023-02-14T08:00:00Z') }] }; },
  };
}
function member() {
  return { descriptor: { accountId: 'member1' },
    async postStatistics(request: { metric: string }) { return { truncated: false, rows: [{ metricType: request.metric, dateRange, count: 0 }] }; },
    async followers(range?: unknown) { return { truncated: false, rows: [range ? { dateRange, memberFollowersCount: 0 } : { memberFollowersCount: 14 }] }; },
  };
}
describe('LinkedIn warehouse semantics', () => {
  it('preserves missing company days and stores gains without fabricating total followers', async () => {
    const batches = await new LinkedInCompanySyncSource(company(), now).fetch(window);
    const daily = batches[0]!;
    expect(daily.rows).toHaveLength(3);
    expect(daily.rows.every(row => row.date === window.from)).toBe(true);
    const followers = daily.rows.find(row => row.statistic === 'followers')!;
    expect(followers.scope).toBe('follower_gains');
    expect(JSON.parse(String(followers.payload_json))).toHaveProperty('followerGains.organicFollowerGain', 2);
    expect(followers).not.toHaveProperty('followers_total');
  });
  it('partitions current company post snapshots by observation date, retaining the real publication date', async () => {
    const snapshot = (await new LinkedInCompanySyncSource(company(), now).fetch(window))[1]!;
    expect(snapshot.window).toEqual({ from: '2026-11-25', to: '2026-11-25' });
    expect(snapshot.rows[0]).toMatchObject({ snapshot_date: '2026-11-25', published_at: '2023-02-14T08:00:00.000Z' });
  });
  it('rejects truncated and wrong-organization reports before producing batches', async () => {
    const truncated = company();
    truncated.posts = async () => ({ truncated: true, rows: [] });
    await expect(new LinkedInCompanySyncSource(truncated, now).fetch(window)).rejects.toThrow(/truncated/);
    const wrong = company();
    wrong.descriptor.accountId = '999';
    await expect(new LinkedInCompanySyncSource(wrong, now).fetch(window)).rejects.toThrow(/organization/);
  });
  it('separates daily member reports from the current follower snapshot', async () => {
    const batches = await new LinkedInMemberSyncSource(member(), now).fetch(window);
    expect(batches[0]!.rows).toHaveLength(5);
    expect(batches[0]!.rows.every(row => row.value === 0)).toBe(true);
    expect(batches[0]!.rows.find(row => row.metric === 'MEMBER_FOLLOWERS_REPORTED')?.scope).toContain('do_not_sum');
    expect(batches[1]!.rows[0]).toMatchObject({ snapshot_date: '2026-11-25', followers_count: 14 });
  });
  it('keeps unavailable member counts null and rejects ambiguous dates or duplicate daily keys', async () => {
    const unavailable = member();
    unavailable.postStatistics = async request => ({ truncated: false, rows: [{ metricType: request.metric, dateRange, count: undefined } as never] });
    expect((await new LinkedInMemberSyncSource(unavailable, now).fetch(window))[0]!.rows[0]!.value).toBeNull();
    const duplicate = member();
    duplicate.postStatistics = async request => ({ truncated: false, rows: [1, 2].map(() => ({ metricType: request.metric, dateRange, count: 1 })) });
    await expect(new LinkedInMemberSyncSource(duplicate, now).fetch(window)).rejects.toThrow(/Duplicate/);
    const wrongDay = member();
    wrongDay.postStatistics = async request => ({ truncated: false, rows: [{ metricType: request.metric, dateRange: { ...dateRange, end: { year: 2026, month: 11, day: 20 } }, count: 1 }] });
    await expect(new LinkedInMemberSyncSource(wrongDay, now).fetch(window)).rejects.toThrow(/one UTC day/);
  });
});
