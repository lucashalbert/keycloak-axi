import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeServer, run, type Seen } from "./helpers.js";

const TOKEN = "eyJ-static-s3cr3t";
const SECRET = "client-s3cr3t-value";
const R = "/admin/realms/demo";
type Srv = Awaited<ReturnType<typeof fakeServer>>;
let srv: Srv;
let env: Record<string, string>;
let cc: Record<string, string>;

beforeAll(async () => {
  srv = await fakeServer({
    "POST /realms/master/protocol/openid-connect/token": (s: Seen) =>
      new URLSearchParams(s.body).get("client_secret") === SECRET ? { body: { access_token: "minted-token", expires_in: 60 } } : { status: 401, body: { error: "unauthorized_client", error_description: "Invalid client or Invalid client credentials" } },
    "GET /admin/realms": [{ id: "1", realm: "master", enabled: true, displayName: "Keycloak" }],
    [`GET ${R}/users`]: [{ id: "u1", username: "alice", enabled: true }],
    [`GET ${R}/users/count`]: 1,
    [`POST ${R}/users`]: () => ({ status: 201, headers: { Location: `${srv.url}${R}/users/new-id` } }),
    [`PUT ${R}/users/u1`]: () => ({ status: 204 }),
    [`DELETE ${R}/users/gone`]: () => ({ status: 404, body: { error: "User not found" } }),
    [`DELETE /admin/realms/nope/users/u1`]: () => ({ status: 404, body: { error: "Realm not found." } }),
    [`POST ${R}/groups`]: () => ({ status: 409, body: { errorMessage: "Top level group named 'ops' already exists." } }),
    [`GET ${R}/clients`]: () => ({ status: 403, body: { error: "HTTP 403 Forbidden" } }),
    [`POST ${R}/organizations/o1/members/invite-user`]: () => ({ status: 204 }),
    [`POST ${R}/organizations/o1/members`]: () => ({ status: 201, headers: { Location: `${srv.url}${R}/organizations/o1/members/u1` } }),
    [`PUT ${R}/users/u1/execute-actions-email`]: () => ({ status: 204 }),
  });
  env = { KEYCLOAK_URL: srv.url, KEYCLOAK_TOKEN: TOKEN, KEYCLOAK_REALM: "demo" };
  cc = { KEYCLOAK_URL: srv.url, KEYCLOAK_CLIENT_ID: "axi", KEYCLOAK_CLIENT_SECRET: SECRET, KEYCLOAK_REALM: "demo" };
});
afterAll(() => srv?.close());

describe("auth and config", () => {
  it("sends a static bearer token", async () => {
    srv.seen.length = 0;
    const r = await run(["get", `${R}/users`], env);
    expect(r.code).toBe(0);
    expect(srv.seen[0].auth).toBe(`Bearer ${TOKEN}`);
  });

  it("gets a client-credentials token once per process and never prints the secret", async () => {
    srv.seen.length = 0;
    const r = await run(["get", "/admin/realms/{realm}/users"], cc);
    expect(r.code).toBe(0);
    const token = srv.seen.filter((s) => s.path.endsWith("/token"));
    expect(token).toHaveLength(1);
    expect(token[0].type).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(token[0].body))).toEqual({ grant_type: "client_credentials", client_id: "axi", client_secret: SECRET });
    expect(srv.seen.filter((s) => !s.path.endsWith("/token")).every((s) => s.auth === "Bearer minted-token")).toBe(true);
    expect(r.out).not.toContain(SECRET);
  });

  it("reports a failed token request without leaking the secret", async () => {
    const r = await run(["get", `${R}/users`], { ...cc, KEYCLOAK_CLIENT_SECRET: "wrong-s3cr3t" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("AUTH_ERROR");
    expect(r.out).toContain("Invalid client credentials");
    expect(r.out).not.toContain("wrong-s3cr3t");
  });

  it("uses KEYCLOAK_AUTH_REALM for the token endpoint", async () => {
    const r = await run(["get", `${R}/users`], { ...cc, KEYCLOAK_AUTH_REALM: "other" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("HTTP 404");
  });

  it("reads the config file, environment wins", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kca-")), "config");
    writeFileSync(file, `# c\nKEYCLOAK_URL=${srv.url}/\nKEYCLOAK_TOKEN="Bearer from-file"\nKEYCLOAK_REALM=demo\n`);
    srv.seen.length = 0;
    await run(["get", "/admin/realms/{realm}/users"], { KEYCLOAK_AXI_CONFIG: file });
    expect(srv.seen[0].auth).toBe("Bearer from-file");
    await run(["get", "/admin/realms/{realm}/users"], { KEYCLOAK_AXI_CONFIG: file, KEYCLOAK_TOKEN: TOKEN });
    expect(srv.seen[2].auth).toBe(`Bearer ${TOKEN}`);
  });

  it("asks for configuration instead of guessing", async () => {
    const r = await run(["get", `${R}/users`], {});
    expect(r.code).toBe(1);
    expect(r.out).toContain("CONFIG_ERROR");
    expect(r.out).toContain("KEYCLOAK_CLIENT_ID");
  });

  it("explains an unreachable server", async () => {
    const r = await run(["get", `${R}/users`], { ...env, KEYCLOAK_URL: "http://127.0.0.1:1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("CONNECTION_ERROR");
  });
});

describe("writes", () => {
  it("refuses to send a write without --confirm", async () => {
    srv.seen.length = 0;
    const r = await run(["delete", `${R}/users/u1`], env);
    expect(r.code).toBe(2);
    expect(r.out).toContain("add --confirm");
    expect(srv.seen).toHaveLength(0);
  });

  it("--dry-run prints the request with token and secret fields redacted, sends nothing", async () => {
    srv.seen.length = 0;
    const body = JSON.stringify({ credentials: [{ type: "password", value: "pw-s3cr3t" }], attributes: { k: ["v"] } });
    const r = await run(["create", "/admin/realms/{realm}/users", "--username", "bob", "--enabled", "--body", body, "-n"], env);
    expect(r.code).toBe(0);
    expect(srv.seen).toHaveLength(0);
    expect(r.out).toContain("method: POST");
    expect(r.out).toContain("Bearer <redacted>");
    expect(r.out).toContain("username: bob");
    expect(r.out).not.toContain("pw-s3cr3t");
    expect(r.out).not.toContain(TOKEN);
  });

  it("--dry-run keeps settings that only look secret (tokenUrl, lifespans) and hides real secrets", async () => {
    const idp = { alias: "a", providerId: "oidc", config: { clientSecret: "idp-s3cr3t", tokenUrl: "https://idp.test/token" } };
    const r = await run(["create", "/admin/realms/{realm}/identity-provider/instances", "--body", JSON.stringify(idp), "-n"], env);
    expect(r.out).toContain('tokenUrl: "https://idp.test/token"');
    expect(r.out).toContain("clientSecret: <redacted>");
    expect(r.out).not.toContain("idp-s3cr3t");
    expect((await run(["set", "/admin/realms/{realm}", "--accessTokenLifespan", "1800", "-n"], env)).out).toContain("accessTokenLifespan: 1800");
  });

  it("sends a JSON body merged from --body and typed field flags; a 201 reports the new id", async () => {
    srv.seen.length = 0;
    const r = await run(["create", "/admin/realms/{realm}/users", "--body", '{"email":"b@x.org","enabled":false}', "--username", "bob", "--enabled", "--notBefore", "5", "--confirm"], env);
    expect(r.code).toBe(0);
    expect(srv.seen[0]).toMatchObject({ method: "POST", path: `${R}/users`, type: "application/json" });
    expect(JSON.parse(srv.seen[0].body)).toEqual({ email: "b@x.org", enabled: true, username: "bob", notBefore: 5 });
    expect(r.out).toContain("created: new-id");
    expect(r.out).toContain(`keycloak-axi get ${R}/users/new-id`);
  });

  it("reads --body from a file", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "kca-")), "u.json");
    writeFileSync(file, '{"firstName":"Ann"}');
    srv.seen.length = 0;
    const r = await run(["set", `${R}/users/u1`, "--body", `@${file}`, "--confirm"], env);
    expect(r.code).toBe(0);
    expect(JSON.parse(srv.seen[0].body)).toEqual({ firstName: "Ann" });
    expect(r.out).toContain(`result: ok (PUT ${R}/users/u1)`);
  });

  it("sends a non-JSON --body as a JSON string and JSON arrays as is", async () => {
    srv.seen.length = 0;
    await run(["create", `${R}/organizations/o1/members`, "--body", "u1", "--confirm"], env);
    expect(srv.seen[0].body).toBe('"u1"');
    await run(["set", `${R}/users/u1/execute-actions-email`, "--body", '["UPDATE_PASSWORD"]', "--confirm"], env);
    expect(srv.seen[1].body).toBe('["UPDATE_PASSWORD"]');
  });

  it("sends documented form parameters as a form body", async () => {
    srv.seen.length = 0;
    const r = await run(["create", `${R}/organizations/o1/members/invite-user`, "--email", "c@x.org", "--confirm"], env);
    expect(r.code).toBe(0);
    expect(srv.seen[0]).toMatchObject({ type: "application/x-www-form-urlencoded", body: "email=c%40x.org" });
  });

  it("treats deleting something already gone as an exit-0 no-op", async () => {
    const r = await run(["delete", `${R}/users/gone`, "--confirm"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("no-op: already absent");
  });

  it("keeps a missing realm on delete a real error", async () => {
    const r = await run(["delete", "/admin/realms/nope/users/u1", "--confirm"], env);
    expect(r.code).toBe(1);
    expect(r.out).toContain("HTTP_404");
    expect(r.out).toContain("Realm not found");
  });

  it("keeps create conflicts as structured errors with the server message", async () => {
    const r = await run(["create", `${R}/groups`, "--name", "ops", "--confirm"], env);
    expect(r.code).toBe(1);
    expect(r.out).toContain("HTTP_409");
    expect(r.out).toContain("already exists");
  });
});

describe("TLS", () => {
  it("rejects a self-signed certificate unless told to skip verification", async () => {
    const tls = await fakeServer({ "GET /admin/realms/demo/users": [] }, { tls: true });
    try {
      const bare = { KEYCLOAK_URL: tls.url, KEYCLOAK_TOKEN: TOKEN };
      const denied = await run(["get", `${R}/users`], bare);
      expect(denied.code).toBe(1);
      expect(denied.out).toContain("KEYCLOAK_INSECURE");
      expect((await run(["get", `${R}/users`, "--insecure"], bare)).code).toBe(0);
      expect((await run(["get", `${R}/users`], { ...bare, KEYCLOAK_INSECURE: "1" })).code).toBe(0);
    } finally {
      await tls.close();
    }
  });
});

describe("errors", () => {
  it("translates HTTP errors with a hint", async () => {
    const r = await run(["get", `${R}/clients`], env);
    expect(r.code).toBe(1);
    expect(r.out).toContain("HTTP_403");
    expect(r.out).toContain("admin role");
    expect(r.out).not.toContain("HTTP 403 Forbidden"); // Keycloak's generic error body repeats the status line
  });
});
