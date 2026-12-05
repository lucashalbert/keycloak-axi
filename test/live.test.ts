import { describe, expect, it } from "vitest";
import { run } from "./helpers.js";

// Opt-in, read-only (GET) smoke test against a real server:
//   KEYCLOAK_LIVE=1 KEYCLOAK_AXI_CONFIG=<file> npm test
const env = { ...(process.env as Record<string, string>) };

describe.skipIf(!process.env.KEYCLOAK_LIVE)("live server (GET only)", () => {
  it("shows the dashboard", async () => {
    const r = await run([], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("realms[");
  });

  it("reads users, clients, groups and roles of the default realm", async () => {
    for (const p of ["users", "clients", "groups", "roles"]) {
      expect((await run(["get", `/admin/realms/{realm}/${p}`], env)).code, p).toBe(0);
    }
  });
});
