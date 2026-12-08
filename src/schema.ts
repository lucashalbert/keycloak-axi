import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";

export type Param = { name: string; required: boolean; description?: string; default?: string };
export type Endpoint = {
  method: string;
  path: string;
  summary: string;
  path_params: Param[];
  query: Param[];
  /** JSON body: a representation name (`UserRepresentation`), `List[...]`, `Map`, `String`, ... */
  body?: { type: string; required: boolean; description?: string };
  /** application/x-www-form-urlencoded body fields */
  form?: Param[];
  returns?: string;
};
/** Bundled reference: endpoints plus representation field types (`{ UserRepresentation: { username: "String" } }`). */
export type Api = { source: string; endpoints: Endpoint[]; defs: Record<string, Record<string, string>> };
export type SNode = { path: string; info?: Record<string, Endpoint>; children?: SNode[] };

export const VERBS: Record<string, string> = { get: "GET", create: "POST", set: "PUT", delete: "DELETE" };
export const VERB_OF: Record<string, string> = { GET: "get", POST: "create", PUT: "set", DELETE: "delete" };

let api: Api | undefined;
export function apiDoc(): Api {
  api ??= JSON.parse(readFileSync(new URL("./apidoc.json", import.meta.url), "utf8")) as Api;
  return api;
}

let tree: SNode | undefined;
export function root(): SNode {
  if (tree) return tree;
  const top: SNode = { path: "" };
  for (const e of apiDoc().endpoints) {
    let node = top;
    for (const seg of e.path.split("/").filter(Boolean)) {
      const path = `${node.path}/${seg}`;
      const kids = (node.children ??= []);
      node = kids.find((c) => c.path === path) ?? (kids.push({ path }), kids[kids.length - 1]);
    }
    (node.info ??= {})[e.method] = e;
  }
  tree = top;
  return tree;
}

const last = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isParam = (seg: string) => /^\{.+\}$/.test(seg);

export type Resolved = { node: SNode; bound: Record<string, string>; template: string };

/**
 * Walk /a/b/c through the tree: a literal segment matches its literal child if there is one, else any {param} child
 * (backtracking, since sibling templates name the same position differently); `{name}` matches only `{name}`.
 * With `method`, a match that has that method wins over the first match.
 */
export function resolve(path: string, method?: string): Resolved {
  const segs = path.split("/").filter(Boolean);
  let deepest: SNode = root();
  let fallback: Resolved | undefined;
  const walk = (node: SNode, i: number, bound: Record<string, string>): Resolved | undefined => {
    if (i === segs.length) {
      const hit = { node, bound, template: node.path || "/" };
      if (!method || node.info?.[method]) return hit;
      fallback ??= hit;
      return undefined;
    }
    const seg = segs[i];
    const kids = node.children ?? [];
    const literal = kids.filter((c) => last(c.path) === seg);
    const tries = isParam(seg) || literal.length ? literal : kids.filter((c) => isParam(last(c.path)));
    for (const c of tries) {
      if (c.path.length > deepest.path.length) deepest = c;
      const name = last(c.path);
      const r = walk(c, i + 1, isParam(name) && !isParam(seg) ? { ...bound, [name.slice(1, -1)]: decodeURIComponent(seg) } : bound);
      if (r) return r;
    }
    return undefined;
  };
  const r = walk(root(), 0, {}) ?? fallback;
  if (r) return r;
  const here = deepest.path || "/";
  const valid = [...new Set((deepest.children ?? []).map((c) => last(c.path)))].join(", ") || "(none)";
  throw new AxiError(`No such path ${path}`, "VALIDATION_ERROR", [`Valid segments under ${here}: ${valid}`, `Run \`keycloak-axi ls ${here}\` to explore`]);
}

/** Field types of a body representation, when the body is a single documented object. */
export function bodyFields(e: Endpoint): Record<string, string> {
  return (e.body && apiDoc().defs[e.body.type]) || {};
}

/** Scalar representation fields can be set with flags; everything else goes through --body. */
export const scalarType = (t = ""): "string" | "boolean" | "integer" | "number" | undefined =>
  /^String\b/.test(t) ? "string" : /^Boolean\b/.test(t) ? "boolean" : /^(Integer|Long)\b/.test(t) ? "integer" : /^(Float|Double|BigDecimal)\b/.test(t) ? "number" : undefined;
