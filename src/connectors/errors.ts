export class ConnectorNotConfiguredError extends Error {
  override readonly name = "ConnectorNotConfiguredError";

  constructor(provider: string) {
    super(`${provider} connector is not configured`);
  }
}

export class ConnectorPolicyError extends Error {
  override readonly name = "ConnectorPolicyError";
}

