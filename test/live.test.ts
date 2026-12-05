import { describe, expect, it } from "vitest";
import { run } from "./helpers.js";

// Opt-in smoke tests against a real server (KEYCLOAK_REALM must name a realm you can write to for the second block):
//   KEYCLOAK_LIVE=1 KEYCLOAK_AXI_CONFIG=<file> npm test                       # read-only (GET)
//   KEYCLOAK_LIVE=1 KEYCLOAK_LIVE_WRITE=1 KEYCLOAK_AXI_CONFIG=<file> npm test # also creates then deletes a user and a group
const env = { ...(process.env as Record<string, string>) };
const R = "/admin/realms/{realm}";

describe.skipIf(!process.env.KEYCLOAK_LIVE)("live server (GET only)", () => {
  it("shows the dashboard", async () => {
    const r = await run([], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("realms[");
  });

  it("reads users, clients, client scopes, groups, roles, sessions, events and IdPs of the default realm", async () => {
    for (const p of ["users", "clients", "client-scopes", "groups", "roles", "client-session-stats", "events", "identity-provider/instances"]) {
      expect((await run(["get", `${R}/${p}`], env)).code, p).toBe(0);
    }
  });
});

describe.skipIf(!process.env.KEYCLOAK_LIVE || !process.env.KEYCLOAK_LIVE_WRITE)("live server (writes)", () => {
  const created = (out: string) => /created: "?([^"\n]+)/.exec(out)?.[1];

  it("creates, reads and deletes a group and a user; a second delete is a no-op", async () => {
    const tag = `kca-live-${Date.now()}`;
    const group = created((await run(["create", `${R}/groups`, "--name", tag, "--confirm"], env)).out);
    const user = created((await run(["create", `${R}/users`, "--username", tag, "--enabled", "--confirm"], env)).out);
    expect(group && user).toBeTruthy();
    expect((await run(["set", `${R}/users/${user}/groups/${group}`, "--confirm"], env)).code).toBe(0);
    expect((await run(["get", `${R}/groups/${group}/members`], env)).out).toContain(tag);
    for (const p of [`users/${user}`, `groups/${group}`]) {
      expect((await run(["delete", `${R}/${p}`, "--confirm"], env)).code, p).toBe(0);
      expect((await run(["delete", `${R}/${p}`, "--confirm"], env)).out, p).toContain("no-op: already absent");
    }
  });
});
