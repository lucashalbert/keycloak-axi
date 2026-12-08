import { describe, expect, it } from "vitest";
import { run } from "./helpers.js";

const env = { KEYCLOAK_URL: "https://kc.test", KEYCLOAK_TOKEN: "sekrit", KEYCLOAK_REALM: "demo" };
const dry = (...args: string[]) => run([...args, "-n"], env);
const USERS = "/admin/realms/{realm}/users";

describe("flag validation", () => {
  it("rejects unknown flags with exit 2 and lists the valid ones", async () => {
    const r = await dry("get", USERS, "--bogus");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Unknown flag --bogus");
    expect(r.out).toContain("--search");
    expect(r.out).toContain("--full");
  });

  it("rejects a missing required flag", async () => {
    const r = await dry("get", "/admin/realms/{realm}/roles-by-id/{role-id}");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Missing required flag: --role-id");
  });

  it("requires a body where the API does", async () => {
    const r = await dry("create", "/admin/realms/{realm}/organizations/{org-id}/members", "--org-id", "o1");
    expect(r.code).toBe(2);
    expect(r.out).toContain("--body");
  });

  it.each([
    [["--enabled", "maybe"], "--enabled is a boolean flag"],
    [["--enabled=maybe"], "expects a boolean"],
    [["--notBefore", "soon"], "expects an integer"],
    [["--username", "a", "--username", "b"], "given more than once"],
    [["--body", "{}", "--body", "{}"], "--body given more than once"],
    [["--body", "[1]", "--username", "a"], "need an object --body"],
    [["--body", "@/nonexistent/u.json"], "Cannot read --body file"],
  ])("rejects %j", async (flags, msg) => {
    const r = await dry("create", USERS, ...flags);
    expect(r.code).toBe(2);
    expect(r.out).toContain(msg);
  });

  it("rejects a flag-looking value given out of line, accepts it inline", async () => {
    const r = await run(["get", USERS, "--search", "-n"], env);
    expect(r.code).toBe(2);
    expect(r.out).toContain("--search needs a value");
    expect((await dry("get", USERS, "--search=-n")).out).toContain("search=-n");
  });

  it.each([
    ["fields", "--fields", "--full"],
    ["limit", "--limit", "-n"],
    ["limit", "--limit=x"],
  ])("rejects a bad --%s value", async (name, ...flags) => {
    const r = await run(["get", USERS, ...flags], env);
    expect(r.code).toBe(2);
    expect(r.out).toContain(`--${name}`);
  });

  it.each(["dry-run", "confirm", "full", "insecure"])("rejects a bad --%s boolean value", async (name) => {
    const r = await run(["create", USERS, `--${name}=maybe`, "--confirm"], env);
    expect(r.code).toBe(2);
    expect(r.out).toContain(`--${name} expects a boolean`);
  });

  it("fills {realm} from KEYCLOAK_REALM, flags, or the path", async () => {
    expect((await dry("get", USERS)).out).toContain("https://kc.test/admin/realms/demo/users");
    expect((await dry("get", USERS, "--realm", "r2")).out).toContain("/admin/realms/r2/users");
    expect((await dry("get", "/admin/realms/r3/users")).out).toContain("/admin/realms/r3/users");
    const none = await run(["get", USERS, "-n"], { ...env, KEYCLOAK_REALM: "" });
    expect(none.code).toBe(2);
    expect(none.out).toContain("KEYCLOAK_REALM");
  });

  it("rejects path flags that conflict with literal path values", async () => {
    const r = await dry("get", "/admin/realms/demo/users", "--realm", "other");
    expect(r.code).toBe(2);
    expect(r.out).toContain("--realm conflicts with path value demo");
  });

  it("encodes path values and repeated query flags", async () => {
    const r = await dry("get", "/admin/realms/{realm}/users/{user-id}", "--user-id", "a b/c");
    expect(r.out).toContain("/users/a%20b%2Fc");
    expect((await dry("get", "/admin/realms/{realm}/events", "--type", "LOGIN", "--type", "LOGOUT")).out).toContain("type=LOGIN&type=LOGOUT");
  });

  it("lets an endpoint's own parameter win over a control flag of the same name", async () => {
    const r = await dry("get", "/admin/realms/{realm}/clients/{client-uuid}/authz/resource-server/policy", "--client-uuid", "c", "--fields", "name");
    expect(r.out).toContain("fields=name");
  });

  it("explains a missing verb on a path", async () => {
    const r = await dry("delete", "/admin/realms/{realm}/users/count");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Available here: get");
  });

  it.each(["post", "put", "patch"])("does not expose %s as a verb", async (verb) => {
    expect((await run([verb, USERS, "-n"], env)).code).toBe(2);
  });

  it("points at valid segments for an unknown path", async () => {
    const r = await dry("get", "/admin/realms/demo/nope");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Valid segments under /admin/realms/{realm}");
  });

  it("resolves sibling templates that name the same position differently", async () => {
    expect((await dry("get", "/admin/realms/demo/authentication/flows/browser/executions")).out).toContain("/flows/browser/executions");
    expect((await dry("get", "/admin/realms/demo/authentication/flows/f1")).out).toContain("/flows/f1");
  });
});

describe("help and ls", () => {
  it("shows endpoint help with flags, body fields and the write warning", async () => {
    const r = await run(["create", USERS, "--help"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("needs --confirm");
    expect(r.out).toContain("returns: nothing");
    expect(r.out).toContain("--username <string>");
    expect(r.out).toContain("--enabled <boolean>");
    expect(r.out).toContain("UserRepresentation");
  });

  it("shows verb help without a path", async () => {
    const r = await run(["delete"], env);
    expect(r.out).toContain("usage: keycloak-axi delete <path>");
  });

  it("lists sub-paths of the realm by default and searches with --grep", async () => {
    const ls = await run(["ls"], env);
    expect(ls.out).toContain('path: "/admin/realms/{realm}"');
    expect(ls.out).toContain("/admin/realms/{realm}/users");
    const g = await run(["ls", "/", "--grep", "brute-force"], env);
    expect(g.out).toContain("attack-detection/brute-force");
    expect((await run(["ls", "/", "--grep", "zzz-none"], env)).out).toContain("0 paths match zzz-none");
  });

  it.each([["--all"], ["-n"]])("rejects ls --grep before %s", async (flag) => {
    const r = await run(["ls", "/", "--grep", flag], env);
    expect(r.code).toBe(2);
    expect(r.out).toContain("--grep needs a value");
  });
});
