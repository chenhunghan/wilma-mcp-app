/**
 * Finland's Wilma addresses, from the list @wilm-ai/wilma-client ships
 * (tenant_list.json). The client's own loader reads it with node:fs and
 * `core` doesn't export it, so the Worker bundles the file directly.
 * Upstream candidate: export the list (or a search) from `core`.
 */
import type { TenantInfo } from "@wilm-ai/wilma-client/core";
import list from "../node_modules/@wilm-ai/wilma-client/tenant_list.json" with { type: "json" };

// The file uses snake_case municipality keys; the CLI's search accepts both.
const tenants = (list as unknown as { wilmat: TenantInfo[] }).wilmat;

export async function listTenants(): Promise<TenantInfo[]> {
  return tenants;
}

/** The listed Wilma at this address, if any. */
export function findTenant(url: string): TenantInfo | undefined {
  const target = url.replace(/\/$/, "").toLowerCase();
  return tenants.find((t) => t.url.replace(/\/$/, "").toLowerCase() === target);
}
