import type { Connector, ConnectorDescriptor, ProviderName } from "./types.js";

export class ConnectorRegistry {
  readonly #connectors = new Map<ProviderName, Connector>();

  register(connector: Connector): void {
    if (this.#connectors.has(connector.descriptor.provider)) {
      throw new Error(`Connector already registered: ${connector.descriptor.provider}`);
    }
    this.#connectors.set(connector.descriptor.provider, connector);
  }

  get<T extends Connector = Connector>(provider: ProviderName): T | undefined {
    return this.#connectors.get(provider) as T | undefined;
  }

  list(): readonly ConnectorDescriptor[] {
    return [...this.#connectors.values()]
      .map((connector) => connector.descriptor)
      .sort((left, right) => left.provider.localeCompare(right.provider));
  }

  /** Releases every connector that holds one, so a one-shot process can exit. */
  async close(): Promise<void> {
    await Promise.all([...this.#connectors.values()].map((connector) => connector.close?.()));
  }

  async health(): Promise<ReadonlyArray<ConnectorDescriptor & { ok: boolean; message?: string }>> {
    return Promise.all(
      [...this.#connectors.values()].map(async (connector) => {
        const health = await connector.healthCheck();
        return {
          ...connector.descriptor,
          ...health,
        };
      }),
    );
  }
}
