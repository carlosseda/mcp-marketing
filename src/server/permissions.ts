export const permissionLevels = ["READ", "WRITE_LOW_RISK", "WRITE_HIGH_RISK"] as const;
export type PermissionLevel = (typeof permissionLevels)[number];

export type ToolPolicy = {
  level: PermissionLevel;
  provider: string;
  requiresExplicitApproval: boolean;
};

const policies = new Map<string, ToolPolicy>();

export function defineToolPolicy(name: string, policy: ToolPolicy): void {
  const existing = policies.get(name);
  if (existing) {
    if (
      existing.level !== policy.level ||
      existing.provider !== policy.provider ||
      existing.requiresExplicitApproval !== policy.requiresExplicitApproval
    ) {
      throw new Error(`A different permission policy is already registered for ${name}`);
    }
    return;
  }
  policies.set(name, policy);
}

export function getToolPolicy(name: string): ToolPolicy | undefined {
  return policies.get(name);
}

export function listToolPolicies(): ReadonlyArray<{ name: string; policy: ToolPolicy }> {
  return [...policies.entries()]
    .map(([name, policy]) => ({ name, policy }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function resetToolPoliciesForTests(): void {
  policies.clear();
}
