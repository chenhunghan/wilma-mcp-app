import { describe, expect, it } from "vitest";
import { findTenant, listTenants } from "../src/tenants.js";
import { resolveTenant, searchTenants } from "../src/vendor/wilmai/tenant-search.js";

describe("school list", () => {
  it("bundles the client's tenant list", async () => {
    expect((await listTenants()).length).toBeGreaterThan(400);
    expect(findTenant("https://espoo.inschool.fi/")?.url).toBe("https://espoo.inschool.fi");
  });

  it("resolves a city to its own Wilma and lists choices for a vague name", async () => {
    expect((await resolveTenant("Helsinki")).url).toBe("https://helsinki.inschool.fi");
    expect((await searchTenants("Tampere", 8)).length).toBeGreaterThan(1);
  });
});
