import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { GoogleCloudConnector, GoogleServiceUsageAdapter, type GoogleCloudAdapter } from '../src/connectors/google-cloud/google-cloud-connector.js';
import { ConnectorRegistry } from '../src/connectors/registry.js';
import { registerGoogleCloudTools } from '../src/tools/system/register-google-cloud-tools.js';
import { getToolPolicy } from '../src/server/permissions.js';
import { toolHarness } from './helpers/tool-harness.js';
const config = loadConfig({ AUTH_MODE: 'none', GOOGLE_CLOUD_PROJECT: 'test-project', GOOGLE_CLOUD_PROJECT_NUMBER: '123' });
const service = (name: string, state = 'ENABLED', project = '123') => ({ name: `projects/${project}/services/${name}.googleapis.com`, config: { name: `${name}.googleapis.com`, title: name, private_configuration: 'not-exposed' }, state });
function fixture(responses: Record<string, unknown>[]) {
  const calls: Parameters<GoogleCloudAdapter['get']>[0][] = [];
  const connector = new GoogleCloudConnector({ config, adapter: { async get(request) { calls.push(request); return responses.shift() ?? {}; } } });
  return { connector, calls };
}
describe('Google Cloud read connector', () => {
  it('follows only opaque page tokens within the configured project and strips unused provider fields', async () => {
    const { connector, calls } = fixture([{ services: [service('bigquery')], nextPageToken: 'page2' }, { services: [service('searchconsole')] }]);
    const result = await connector.services(10);
    expect(result.services).toHaveLength(2);
    expect(result.truncated).toBe(false);
    expect(calls[1]).toMatchObject({ projectNumber: '123', pageToken: 'page2' });
    expect(JSON.stringify(result)).not.toContain('private_configuration');
    expect(result.access_note).toContain('does not confirm access');
  });
  it('marks capped lists as truncated and rejects repeated pages and foreign projects', async () => {
    const capped = fixture([{ services: [service('bigquery')], nextPageToken: 'more' }]);
    expect((await capped.connector.services(1)).truncated).toBe(true);
    const repeated = fixture([{ nextPageToken: 'repeat' }, { nextPageToken: 'repeat' }]);
    await expect(repeated.connector.services()).rejects.toThrow(/pagination/);
    await expect(fixture([{ services: [service('bigquery', 'ENABLED', '999')] }]).connector.services()).rejects.toThrow(/project/);
  });
  it('distinguishes disabled services and refuses mutation paths before requesting anything', async () => {
    const { connector, calls } = fixture([service('searchconsole', 'DISABLED')]);
    expect((await connector.service('searchconsole.googleapis.com')).service.state).toBe('DISABLED');
    for (const input of ['https://evil.invalid', 'bigquery.googleapis.com:enable', '../services/bigquery.googleapis.com']) await expect(connector.service(input)).rejects.toThrow(/Invalid/);
    expect(calls).toHaveLength(1);
    await expect(connector.services(501)).rejects.toThrow(/limit/);
  });
  it('requires project configuration and does not leak the Google credential into its descriptor', async () => {
    const connector = new GoogleCloudConnector({ config: loadConfig({ AUTH_MODE: 'none' }) });
    expect(connector.descriptor.status).toBe('not_configured');
    await expect(connector.services()).rejects.toThrow(/not configured/);
    expect(JSON.stringify(fixture([]).connector.descriptor)).not.toContain('keyFilename');
    const adapter = new GoogleServiceUsageAdapter();
    await expect(adapter.get({ projectNumber: '../another', timeoutMs: 1000 })).rejects.toThrow(/Invalid/);
  });
  it('registers only audited READ tools and reports service state without enabling it', async () => {
    const { connector } = fixture([service('bigquery')]);
    const registry = new ConnectorRegistry(); registry.register(connector);
    const result = await toolHarness(registerGoogleCloudTools, config, registry)<{ service: { state: string } }>('google_cloud_api', { service_name: 'bigquery.googleapis.com' });
    expect(result.service.state).toBe('ENABLED');
    for (const tool of ['google_cloud_apis', 'google_cloud_api']) expect(getToolPolicy(tool)).toMatchObject({ level: 'READ', provider: 'google_cloud', requiresExplicitApproval: false });
  });
});
