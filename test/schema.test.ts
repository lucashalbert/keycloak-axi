import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { flagSpecs, pathNamesOf } from "../src/flags.js";
import { callCommand, endpointHelp } from "../src/run.js";
import { apiDoc, resolve, root, type SNode, VERB_OF } from "../src/schema.js";
import { fakeServer } from "./helpers.js";

const endpoints: { node: SNode; method: string }[] = [];
(function walk(n: SNode) {
  for (const m of Object.keys(n.info ?? {})) endpoints.push({ node: n, method: m });
  n.children?.forEach(walk);
})(root());

/** Flags that satisfy every required input of an endpoint. */
function requiredFlags(template: string, method: string): string[] {
  const specs = flagSpecs(resolve(template, method).node.info![method], template);
  return Object.entries(specs)
    .filter(([, s]) => s.required)
    .flatMap(([k, s]) => (s.kind === "body" ? ["--body", "{}"] : [`--${k}`, `v-${k}`]));
}
const real = (template: string) => template.replace(/\{([^}]+)\}/g, (_, n: string) => `v-${n}`);

describe("bundled API reference", () => {
  it("covers the documented Admin REST API", () => {
    expect(apiDoc().endpoints.length).toBeGreaterThan(400);
    expect(endpoints.length).toBe(apiDoc().endpoints.length);
    expect(new Set(endpoints.map((e) => e.method))).toEqual(new Set(["GET", "POST", "PUT", "DELETE"]));
    for (const area of ["clients", "client-scopes", "users", "groups", "roles", "sessions", "events", "admin-events", "identity-provider"]) {
      expect(endpoints.some((e) => e.node.path.startsWith(`/admin/realms/{realm}/${area}`)), area).toBe(true);
    }
  });

  it("resolves every path to its own node", () => {
    for (const { node } of endpoints) expect(resolve(node.path).node).toBe(node);
  });

  it("renders help for every endpoint", () => {
    for (const { node, method } of endpoints) {
      const help = endpointHelp(VERB_OF[method], node.path, node.info![method], {});
      expect(help.usage).toContain(node.path);
    }
  });
});

describe("every endpoint against a mocked API", () => {
  let srv: Awaited<ReturnType<typeof fakeServer>>;
  beforeAll(async () => {
    srv = await fakeServer({}, { fallback: (s) => (s.method === "GET" ? { body: { ok: true } } : { status: 204 }) });
  });
  afterAll(() => srv?.close());

  it("sends each method to its path with the bearer token", async () => {
    const cfg = loadConfig({ KEYCLOAK_AXI_CONFIG: "/nonexistent", KEYCLOAK_URL: srv.url, KEYCLOAK_TOKEN: "t" });
    for (const { node, method } of endpoints) {
      srv.seen.length = 0;
      const args = [node.path, ...requiredFlags(node.path, method), ...(method === "GET" ? [] : ["--confirm"])];
      const out = await callCommand(VERB_OF[method], args, cfg);
      const hit = srv.seen[0];
      expect(hit, `${method} ${node.path}`).toBeDefined();
      expect(hit.method).toBe(method);
      expect(decodeURIComponent(hit.path)).toBe(real(node.path));
      expect(hit.auth).toBe("Bearer t");
      expect(out, `${method} ${node.path}`).toBeTypeOf("object");
      expect(pathNamesOf(node.path).every((n) => !decodeURIComponent(hit.path).includes(`{${n}}`))).toBe(true);
    }
  });
});
