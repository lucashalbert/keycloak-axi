import { AxiError } from "axi-sdk-js";
import { buildRequest, httpError, redacted, send, type Wire } from "./client.js";
import { CONFIG_HELP, type Config, hasAuth } from "./config.js";
import { flagSpecs, parseFlags, type Parsed } from "./flags.js";
import { keyOf, shape } from "./output.js";
import { apiDoc, type Endpoint, isParam, resolve, type SNode, VERB_OF, VERBS } from "./schema.js";

type Out = Record<string, unknown>;
const WRITE = (m: string) => m !== "GET";
const clipText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const firstLine = (s = "", n = 80) => clipText(s.split(/\.\s/)[0].replace(/\s+/g, " "), n);
const verbsOf = (n: SNode) => Object.keys(n.info ?? {}).map((m) => VERB_OF[m]).join("|");
const bad = (msg: string, help: string[] = []) => new AxiError(msg, "VALIDATION_ERROR", help);
const GLOBAL = "-n/--dry-run (print request, send nothing), --confirm (send a write), --fields a,b|all, --limit N (0=all), --full, --insecure";

export const DEFAULT_LS = "/admin/realms/{realm}";

export function endpointHelp(verb: string, template: string, e: Endpoint, bound: Record<string, string>): Out {
  const specs = flagSpecs(e, template);
  const rows = Object.entries(specs)
    .filter(([k, s]) => s.kind !== "field" && !(s.kind === "path" && k in bound))
    .map(([k, s]) => ({
      flag: `--${k}`,
      required: s.kind === "path" ? (k === "realm" ? "yes (default: KEYCLOAK_REALM)" : "yes (or put the value in the path)") : s.required ? "yes" : "no",
      description: clipText(s.description ?? "", 100),
    }));
  const fields = Object.entries(specs).filter(([, s]) => s.kind === "field");
  const required = rows.filter((r) => r.required.startsWith("yes") && r.flag !== "--realm").map((r) => `${r.flag} <v>`).join(" ");
  return {
    usage: `keycloak-axi ${verb} ${template} ${required}`.trim() + " [flags]",
    description: e.summary || "(undocumented)",
    method: WRITE(e.method) ? `${e.method} (changes server state: needs --confirm; preview with --dry-run)` : e.method,
    returns: e.returns ?? "nothing",
    ...(rows.length ? { flags: rows } : {}),
    ...(fields.length
      ? { "body-fields": `${fields.map(([k, s]) => `--${k} <${s.type}>`).join(" ")} (scalar ${e.body!.type} fields, merged over --body; set other fields with --body)` }
      : {}),
    global: GLOBAL,
  };
}

export const VERB_HELP: Record<string, string> = Object.fromEntries(
  Object.entries({ get: "GET: read", create: "POST: create / run an action (changes server state)", set: "PUT: update (changes server state)", delete: "DELETE: remove (destructive)" }).map(
    ([v, what]) => [
      v,
      `usage: keycloak-axi ${v} <path> [--param value ...] ${v === "get" ? "" : "--confirm | --dry-run"}\n${what}. <path> is an Admin API path such as /admin/realms/{realm}/users; {placeholders} become flags.\n` +
        `Run \`keycloak-axi ${v} <path> --help\` for the endpoint's flags, \`keycloak-axi ls [path]\` to browse paths.\n` +
        `examples:\n  keycloak-axi ${v} /admin/realms/{realm}/users --help\n  keycloak-axi ${v} /admin/realms/{realm}/users${v === "get" ? " --search alice" : " --dry-run"}\n`,
    ],
  ),
);

/** Build the JSON or form payload from --body, body-field flags and form flags. */
function payloadOf(p: Parsed): { json: unknown } | { form: Wire } | undefined {
  if (Object.keys(p.form).length) return { form: p.form };
  const hasFields = Object.keys(p.fields).length > 0;
  if (!hasFields) return p.body === undefined ? undefined : { json: p.body };
  const base = p.body ?? {};
  if (typeof base !== "object" || base === null || Array.isArray(base)) throw bad("Field flags need an object --body (or none)", ["Put every field in --body instead"]);
  return { json: { ...base, ...p.fields } };
}

/** Total from a sibling `/count` endpoint (users, groups, organizations, ...), same filters; best effort. */
async function totalOf(cfg: Config, template: string, real: string, query: Wire): Promise<number | undefined> {
  const ce = apiDoc().endpoints.find((x) => x.method === "GET" && x.path === `${template}/count`);
  if (!ce) return undefined;
  const names = new Set(ce.query.map((q) => q.name));
  const q = Object.fromEntries(Object.entries(query).filter(([k]) => names.has(k) && k !== "first" && k !== "max"));
  try {
    const r = await send(cfg, buildRequest(cfg, "GET", `${real}/count`, q));
    const n = typeof r.data === "number" ? r.data : (r.data as { count?: unknown } | null)?.count;
    return r.status < 400 && typeof n === "number" ? n : undefined;
  } catch {
    return undefined; // ponytail: the count is an extra; the list itself already succeeded
  }
}

/** Location header -> API path relative to KEYCLOAK_URL. */
function locationPath(cfg: Config, location: string): string {
  const p = new URL(location, cfg.url).pathname;
  const base = new URL(cfg.url ?? "http://x").pathname.replace(/\/$/, "");
  return base && p.startsWith(base) ? p.slice(base.length) : p;
}

export async function callCommand(verb: string, args: string[], cfg: Config): Promise<Out | string> {
  const method = VERBS[verb];
  const path = args[0];
  if (!path || path === "--help") return VERB_HELP[verb] ?? "";
  if (!path.startsWith("/")) throw bad(`Expected an API path starting with /, got ${path}`, [`Run \`keycloak-axi ls ${DEFAULT_LS}\` to browse paths`]);

  const r = resolve(path, method);
  const e = r.node.info?.[method];
  if (!e) {
    const have = verbsOf(r.node);
    throw bad(`${r.template} has no ${method} (${verb})`, [have ? `Available here: ${have}` : `Not an endpoint; run \`keycloak-axi ls ${r.template}\``]);
  }
  const rest = args.slice(1);
  if (rest.includes("--help")) return endpointHelp(verb, r.template, e, r.bound);

  const parsed = parseFlags(rest, flagSpecs(e, r.template), r.bound, cfg.realm);
  const conf = parsed.control.insecure ? { ...cfg, insecure: true } : cfg;
  const real = r.template
    .split("/")
    .map((s) => (isParam(s) ? encodeURIComponent(parsed.path[s.slice(1, -1)]) : s))
    .join("/");
  const req = buildRequest(conf, method, real, parsed.query, payloadOf(parsed));

  if (parsed.control.dryRun) {
    return { "dry-run": redacted(req), help: [WRITE(method) ? "Run again with --confirm instead of --dry-run to send it" : "Run again without --dry-run to send it"] };
  }
  if (WRITE(method) && !parsed.control.confirm) {
    throw bad(`${verb} ${real} changes server state; add --confirm to send it`, [`Preview first with \`keycloak-axi ${verb} ${path} ... --dry-run\``]);
  }
  const reply = await send(conf, req);
  if (reply.status >= 400) {
    if (method === "DELETE" && reply.status === 404 && !/realm not found/i.test(reply.message)) {
      return { result: `no-op: already absent (DELETE ${real}; HTTP 404: ${reply.message})` };
    }
    throw httpError(reply);
  }
  if (WRITE(method) && reply.location) {
    const loc = locationPath(conf, reply.location);
    return { created: loc.slice(loc.lastIndexOf("/") + 1), location: loc, help: [`Run \`keycloak-axi get ${loc}\` to read it`] };
  }
  if (WRITE(method) && (reply.data === null || reply.data === "")) return { result: `ok (${method} ${real})` };

  const s = shape(reply.data, { key: keyOf(r.template), ...parsed.control });
  const out: Out = {};
  const help: string[] = [];
  if (Array.isArray(reply.data) && reply.data.length) {
    const total = (await totalOf(conf, r.template, real, parsed.query)) ?? s.total!;
    if (total > s.shown!) out.count = `${s.shown} of ${total} total`;
    if (s.total! > s.shown!) help.push(`Run \`keycloak-axi ${verb} ${path} --limit 0\` for all ${s.total} returned rows`);
    const pages = e.query.some((q) => q.name === "max");
    if (pages && total > s.total!) help.push(`Page with \`--first <offset> --max <n>\` (the server returned ${s.total})`);
    help.push("Add `--fields a,b` to choose columns (`--fields all` for every column)");
    const item = r.node.children?.find((c) => isParam(c.path.slice(c.path.lastIndexOf("/") + 1)) && c.info?.GET);
    if (item) help.push(`Run \`keycloak-axi get ${path}/<${item.path.slice(item.path.lastIndexOf("{") + 1, -1)}>\` for one item`);
  }
  Object.assign(out, s.out);
  if (s.clipped) help.push("Add `--full` for untruncated text");
  return help.length ? { ...out, help } : out;
}

function descendants(n: SNode): SNode[] {
  return (n.children ?? []).flatMap((c) => [c, ...descendants(c)]);
}

export function lsCommand(args: string[]): Out {
  const path = args[0]?.startsWith("/") ? args[0] : DEFAULT_LS;
  const rest = args[0]?.startsWith("/") ? args.slice(1) : args;
  let all = false;
  let grep: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--all") all = true;
    else if (rest[i] === "--grep" && rest[i + 1] && !rest[i + 1].startsWith("-")) grep = rest[++i].toLowerCase();
    else if (rest[i] === "--grep") throw bad("--grep needs a value");
    else throw bad(`Unknown argument ${rest[i]} for \`ls\``, ["Valid: [path] --all --grep <text> (--help always allowed)"]);
  }
  const r = resolve(path);
  const nodes = all || grep ? descendants(r.node) : (r.node.children ?? []);
  const row = (n: SNode) => ({ path: n.path, verbs: verbsOf(n) || "(none)", summary: firstLine(n.info?.GET?.summary ?? Object.values(n.info ?? {})[0]?.summary) });
  const rows = nodes.map(row).filter((x) => !grep || `${x.path} ${x.summary}`.toLowerCase().includes(grep));
  const out: Out = { path: r.template, verbs: verbsOf(r.node) || "(none)" };
  out[grep ? "matches" : "paths"] = rows.length ? rows : grep ? `0 paths match ${grep}` : "0 sub-paths (leaf)";
  const help = ["Run `keycloak-axi get <path> --help` (or create/set/delete) for an endpoint's flags"];
  if (!all && !grep && rows.length) help.push(`Run \`keycloak-axi ls ${path} --all\` for every nested path, or \`--grep <text>\` to search`);
  return { ...out, help };
}

export async function homeCommand(cfg: Config): Promise<Out> {
  if (!cfg.url || !hasAuth(cfg)) return { server: "not configured", help: CONFIG_HELP };
  const reply = await send(cfg, buildRequest(cfg, "GET", "/admin/realms", { briefRepresentation: ["true"] }));
  if (reply.status >= 400) throw httpError(reply);
  const realms = shape(reply.data, { key: "realms", limit: 100, full: false, fields: "realm,enabled,displayName" });
  return {
    server: cfg.url,
    auth: cfg.token ? "bearer token" : `client credentials (${cfg.clientId}@${cfg.authRealm})`,
    realm: cfg.realm ?? "(none; set KEYCLOAK_REALM or pass --realm)",
    ...realms.out,
    help: [
      `Run \`keycloak-axi ls ${DEFAULT_LS}\` to browse the API, \`keycloak-axi ls / --grep <text>\` to search it`,
      "Run `keycloak-axi get /admin/realms/{realm}/users --search <text>` to find users ({realm} defaults to KEYCLOAK_REALM)",
      "Run `keycloak-axi <get|create|set|delete> <path> --help` for an endpoint's flags",
    ],
  };
}

