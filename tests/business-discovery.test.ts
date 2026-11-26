import { describe, expect, it } from "vitest";
import type { GoogleBusinessAdapter, GoogleBusinessParameters, GoogleBusinessService } from "../src/connectors/google-business/google-business-connector.js";
import { discoverBusinessLocations, selectBusinessLocation } from "../src/connectors/google-business/discovery.js";

type Call = { service: GoogleBusinessService; path: string; parameters?: GoogleBusinessParameters };

class FakeAdapter implements GoogleBusinessAdapter {
  calls: Call[] = [];

  async get(options: Call & { timeoutMs: number }) {
    this.calls.push(options);
    if (options.service === "account_management") {
      return options.parameters?.pageToken
        ? { accounts: [{ name: "accounts/22", accountName: "Second account" }] }
        : { accounts: [{ name: "accounts/11", accountName: "First account" }], nextPageToken: "accounts-next" };
    }
    if (options.path === "/v1/accounts/11/locations") {
      return options.parameters?.pageToken
        ? { locations: [{ name: "locations/102", title: "Second location" }] }
        : { locations: [{ name: "locations/101", title: "My Project" }], nextPageToken: "locations-next" };
    }
    return { locations: [] };
  }
}

describe("Business Profile discovery", () => {
  it("pages through accounts and locations with the required read mask", async () => {
    const adapter = new FakeAdapter();
    const locations = await discoverBusinessLocations(adapter, 5_000);
    expect(locations).toEqual([
      { accountId: "11", accountName: "First account", locationId: "101", title: "My Project" },
      { accountId: "11", accountName: "First account", locationId: "102", title: "Second location" },
    ]);
    expect(adapter.calls).toHaveLength(5);
    expect(adapter.calls[0]).toMatchObject({ service: "account_management", path: "/v1/accounts", parameters: { pageSize: 20 } });
    expect(adapter.calls[2]).toMatchObject({
      service: "business_information",
      path: "/v1/accounts/11/locations",
      parameters: { readMask: "name,title", pageSize: 100 },
    });
  });

  it("requires an unambiguous selection before writing IDs", async () => {
    const locations = await discoverBusinessLocations(new FakeAdapter(), 5_000);
    expect(() => selectBusinessLocation(locations)).toThrow(/exactly one/);
    expect(selectBusinessLocation(locations, "101")).toMatchObject({ accountId: "11", locationId: "101" });
    expect(() => selectBusinessLocation(locations, "999")).toThrow(/found 0/);
  });
});
