// Refresh src/apidoc.json from the documented Keycloak Admin REST API reference (HTML, not the OpenAPI preview).
//   npm run update-schema [-- <url-or-file>]
import { readFile, writeFile } from "node:fs/promises";
import type { Api, Endpoint, Param } from "../src/schema.js";

const SRC = process.argv[2] ?? "https://www.keycloak.org/docs-api/latest/rest-api/index.html";
const html = /^https?:/.test(SRC) ? await (await fetch(SRC)).text() : await readFile(SRC, "utf8");

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string): string => {
  const d = s.replace(/&(#\d+|[a-z]+);/g, (m, e: string) => (e[0] === "#" ? String.fromCharCode(Number(e.slice(1))) : (ENTITIES[e] ?? m)));
  return d === s ? d : decode(d); // some descriptions are double-escaped (`&amp;quot;`)
};
const text = (s: string) => decode(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const rows = (table: string) =>
  [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
    .map((r) => [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]))
    .filter((cells) => cells.length);
/** Rows of the table that follows the `{title}` heading inside `chunk`. */
function tableAfter(chunk: string, title: string): string[][] {
  const at = chunk.indexOf(`>${title}</h`);
  if (at < 0) return [];
  return rows(chunk.slice(at, chunk.indexOf("</table>", at)));
}
/** `<strong>name</strong><br><em>required</em>` cell. */
function nameCell(cell: string): { name: string; required: boolean } {
  return { name: text(/<strong>([\s\S]*?)<\/strong>/.exec(cell)?.[1] ?? cell), required: /<em>required<\/em>/.test(cell) };
}
const nullish = (s: string) => (s === "" || s === "null" ? undefined : s);
function params(chunk: string, title: string): Param[] {
  return tableAfter(chunk, title).map(([n, desc = "", def = ""]) => {
    const p: Param = { ...nameCell(n) };
    const d = nullish(text(desc));
    const dv = nullish(text(def));
    return { ...p, ...(d ? { description: d } : {}), ...(dv ? { default: dv } : {}) };
  });
}

const defsAt = html.indexOf('<h2 id="models"');
if (defsAt < 0) throw new Error(`no models section in ${SRC}`);
/** Body cell: optional description, then the type link (`RoleRepresentation`, `List[RoleRepresentation]`, `[string]`). */
function bodyOf(cells: string[]): Endpoint["body"] {
  const cell = cells[1] ?? "";
  const m = /((?:\w+\[)?<a [^>]*>[^<]*<\/a>\]?)\s*<\/p>\s*$/.exec(cell);
  const description = nullish(text(m ? cell.slice(0, m.index) : ""));
  return { type: text(m ? m[1] : cell), required: nameCell(cells[0]).required, ...(description ? { description } : {}) };
}
const heads = [...html.slice(0, defsAt).matchAll(/<h4 id="[^"]*">(?:<a [^>]*><\/a>)?(GET|POST|PUT|DELETE|PATCH) (\/[^<]*)<\/h4>/g)];
const endpoints: Endpoint[] = heads.map((h, i) => {
  const chunk = html.slice(h.index, i + 1 < heads.length ? heads[i + 1].index : defsAt);
  const firstSect = chunk.indexOf('<div class="sect4">');
  const summary = [...chunk.slice(0, firstSect < 0 ? undefined : firstSect).matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => text(m[1])).join(" ");
  const body = tableAfter(chunk, "Body Parameter")[0];
  const ok = tableAfter(chunk, "Responses").find(([code]) => /^2\d\d$/.test(text(code)));
  const returns = ok ? nullish(text(ok[2] ?? "").replace("<<>>", "")) : undefined;
  const form = params(chunk, "Form Parameters");
  const e: Endpoint = {
    method: h[1],
    path: h[2],
    summary,
    path_params: params(chunk, "Path Parameters").map(({ name, description }) => ({ name, required: true, ...(description ? { description } : {}) })),
    query: params(chunk, "Query Parameters"),
  };
  if (body) e.body = bodyOf(body);
  if (form.length) e.form = form;
  if (returns) e.returns = returns;
  return e;
});

const defs: Api["defs"] = {};
for (const m of html.slice(defsAt).matchAll(/<h3 id="([^"]+)">[\s\S]*?(<table[\s\S]*?<\/table>)/g)) {
  defs[m[1]] = Object.fromEntries(rows(m[2]).map(([n, type = "", format = ""]) => [nameCell(n).name, [text(type), text(format)].filter(Boolean).join(" ")]));
}

const api: Api = { source: SRC.startsWith("http") ? SRC : "local file", endpoints, defs };
await writeFile(new URL("../src/apidoc.json", import.meta.url), `${JSON.stringify(api)}\n`);
const by = (m: string) => endpoints.filter((e) => e.method === m).length;
console.log(`wrote src/apidoc.json (${endpoints.length} methods: ${by("GET")} GET, ${by("POST")} POST, ${by("PUT")} PUT, ${by("DELETE")} DELETE; ${Object.keys(defs).length} representations)`);
