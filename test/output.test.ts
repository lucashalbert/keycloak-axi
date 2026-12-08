import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeServer, run, type Seen } from "./helpers.js";

const R = "/admin/realms/demo";
const users = Array.from({ length: 5 }, (_, i) => ({ id: `u${i}`, username: `user${i}`, email: `u${i}@x.org`, enabled: true, createdTimestamp: 1, notes: "n".repeat(300) }));
type Srv = Awaited<ReturnType<typeof fakeServer>>;
let srv: Srv;
let env: Record<string, string>;

beforeAll(async () => {
  srv = await fakeServer({
    "GET /admin/realms": [
      { id: "1", realm: "master", enabled: true, displayName: "Keycloak" },
      { id: "2", realm: "demo", enabled: true },
    ],
    [`GET ${R}/users`]: users,
    [`GET ${R}/users/count`]: (s: Seen) => ({ body: new URLSearchParams(s.url.split("?")[1]).get("search") === "user" ? 42 : 5 }),
    [`GET ${R}/groups`]: [],
    [`GET ${R}/groups/count`]: { count: 0 },
    [`GET ${R}/users/u1`]: { id: "u1", username: "user1", description: "d".repeat(900) },
    [`GET ${R}/events`]: [{ time: 1, type: "LOGIN", userId: "u1", ipAddress: "10.0.0.1", details: { a: 1 } }],
    [`GET ${R}/client-session-stats`]: [],
    [`GET ${R}/users/u1/sessions`]: [],
    [`GET ${R}/attack-detection/brute-force/users/u1`]: {},
  });
  env = { KEYCLOAK_URL: srv.url, KEYCLOAK_TOKEN: "t", KEYCLOAK_REALM: "demo" };
});
afterAll(() => srv?.close());

describe("output", () => {
  it("shows a compact table with id-like columns first", async () => {
    const r = await run(["get", "/admin/realms/{realm}/users"], env);
    expect(r.out).toMatch(/users\[5\]\{id,username,email,enabled\}:/);
    expect(r.out).not.toContain("notes");
    expect(r.out).toContain("keycloak-axi get /admin/realms/{realm}/users/<user-id>");
  });

  it("adds the server-side total from the /count sibling with the same filters", async () => {
    srv.seen.length = 0;
    const r = await run(["get", "/admin/realms/{realm}/users", "--search", "user", "--max", "5"], env);
    expect(r.out).toContain("count: 5 of 42 total");
    expect(r.out).toContain("--first <offset> --max <n>");
    const count = srv.seen.find((s) => s.path.endsWith("/count"))!;
    expect(count.url).toContain("search=user");
    expect(count.url).not.toContain("max=");
  });

  it("limits rows locally and says how to see them all", async () => {
    const r = await run(["get", `${R}/users`, "--limit", "2"], env);
    expect(r.out).toMatch(/users\[2\]/);
    expect(r.out).toContain("count: 2 of 5 total");
    expect(r.out).toContain("--limit 0");
  });

  it("selects columns with --fields and expands text with --full", async () => {
    const clipped = await run(["get", `${R}/users`, "--fields", "id,notes", "--limit", "1"], env);
    expect(clipped.out).not.toContain("n".repeat(121));
    expect(clipped.out).toContain("--full");
    const full = await run(["get", `${R}/users`, "--fields", "id,notes", "--full"], env);
    expect(full.out).toContain("users[5]{id,notes}:");
    expect(full.out).toContain("n".repeat(300));
  });

  it("truncates long text in detail views and says how to see it all", async () => {
    const r = await run(["get", `${R}/users/u1`], env);
    expect(r.out).toContain("truncated, 900 chars total");
    expect(r.out).toContain("--full");
  });

  it("states empty results explicitly", async () => {
    expect((await run(["get", `${R}/groups`], env)).out).toContain("groups: 0 results");
    expect((await run(["get", `${R}/users/u1/sessions`], env)).out).toContain("sessions: 0 results");
    expect((await run(["get", `${R}/attack-detection/brute-force/users/u1`], env)).out).toContain("users: 0 entries");
  });

  it("stringifies nested cells in tables", async () => {
    const r = await run(["get", `${R}/events`, "--fields", "type,details"], env);
    expect(r.out).toContain('LOGIN,"{\\"a\\":1}"');
  });

  it("shows the dashboard with realms and next steps", async () => {
    const r = await run([], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain('description: "Agent ergonomic CLI for the Keycloak Admin REST API');
    expect(r.out).toMatch(/realms\[2\]\{realm,enabled,displayName\}:/);
    expect(r.out).toContain("auth: bearer token");
    expect(r.out).toContain("keycloak-axi ls /admin/realms/{realm}");
  });

  it("shows setup help on the dashboard when unconfigured", async () => {
    const r = await run([], {});
    expect(r.code).toBe(0);
    expect(r.out).toContain("server: not configured");
    expect(r.out).toContain("KEYCLOAK_URL");
  });
});
