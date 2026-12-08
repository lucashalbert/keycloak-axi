import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import type { Wire } from "./client.js";
import { bodyFields, type Endpoint, isParam, scalarType } from "./schema.js";

export type Control = { dryRun: boolean; confirm: boolean; full: boolean; insecure: boolean; fields?: string; limit: number };
export const DEFAULT_LIMIT = 100;
export type Kind = "path" | "query" | "form" | "field" | "body";
export type FlagSpec = { kind: Kind; required: boolean; type: "string" | "boolean" | "integer" | "number"; description?: string };
export type Parsed = { path: Record<string, string>; query: Wire; form: Wire; fields: Record<string, unknown>; body?: unknown; control: Control };

const BOOL_FLAGS = ["dry-run", "confirm", "full", "insecure"] as const;
const VALUE_FLAGS = ["fields", "limit"] as const;
export const CONTROL_FLAGS = [...BOOL_FLAGS, ...VALUE_FLAGS];
const TRUE = /^(1|true|yes|on)$/i;
const FALSE = /^(0|false|no|off)$/i;
const BOOLISH = /^(1|0|true|false|yes|no|on|off)$/i;

const bad = (msg: string, help: string[] = []) => new AxiError(msg, "VALIDATION_ERROR", help);

/** Placeholder names in a path template, in order. */
export const pathNamesOf = (template: string): string[] =>
  template.split("/").filter(isParam).map((s) => s.slice(1, -1));

/**
 * Every flag an endpoint takes. Path and query/form names come first; a representation field with the
 * same name is then only settable through --body.
 */
export function flagSpecs(e: Endpoint, template: string): Record<string, FlagSpec> {
  const out: Record<string, FlagSpec> = {};
  const desc = (d?: string) => (d ? { description: d } : {});
  for (const n of pathNamesOf(template)) {
    out[n] = { kind: "path", required: true, type: "string", ...desc(e.path_params.find((p) => p.name === n)?.description) };
  }
  for (const p of e.query) out[p.name] ??= { kind: "query", required: p.required, type: "string", ...desc(p.description) };
  for (const p of e.form ?? []) out[p.name] ??= { kind: "form", required: p.required, type: "string", ...desc(p.description) };
  if (e.body) out.body ??= { kind: "body", required: e.body.required, type: "string", description: `${e.body.type} as JSON, or @file${e.body.description ? `: ${e.body.description}` : ""}` };
  for (const [k, t] of Object.entries(bodyFields(e))) {
    const type = scalarType(t);
    if (type) out[k] ??= { kind: "field", required: false, type, description: `${e.body!.type}.${k}` };
  }
  return out;
}

function coerce(flag: string, type: FlagSpec["type"], raw: string): string | number | boolean {
  if (type === "boolean") {
    if (TRUE.test(raw)) return true;
    if (FALSE.test(raw)) return false;
    throw bad(`--${flag} expects a boolean (true/false), got "${raw}"`);
  }
  if (type === "integer" || type === "number") {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n) || (type === "integer" && !Number.isInteger(n))) {
      throw bad(`--${flag} expects ${type === "integer" ? "an integer" : "a number"}, got "${raw}"`);
    }
    return n;
  }
  return raw;
}

/** `--body` value: `@file` reads the file; JSON text is parsed; anything else is sent as a JSON string. */
function bodyValue(raw: string): unknown {
  let text = raw;
  if (raw.startsWith("@")) {
    try {
      text = readFileSync(raw.slice(1), "utf8");
    } catch (e) {
      throw bad(`Cannot read --body file ${raw.slice(1)}: ${(e as Error).message}`);
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    if (raw.startsWith("@")) throw bad(`--body file ${raw.slice(1)} is not valid JSON`);
    return text;
  }
}

/** Parse `--flag value` tokens against the endpoint's flags. `{realm}` falls back to `defaultRealm`. */
export function parseFlags(tokens: string[], specs: Record<string, FlagSpec>, bound: Record<string, string>, defaultRealm?: string): Parsed {
  const control: Control = { dryRun: false, confirm: false, full: false, insecure: false, limit: DEFAULT_LIMIT };
  const out: Parsed = { path: { ...bound }, query: {}, form: {}, fields: {}, control };
  const valid = () =>
    [...Object.keys(specs).filter((k) => !(specs[k].kind === "path" && k in bound)), ...CONTROL_FLAGS.filter((k) => !specs[k])].map((k) => `--${k}`);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "-n") {
      control.dryRun = true;
      continue;
    }
    if (!tok.startsWith("--")) {
      const prev = tokens[i - 1]?.startsWith("--") && !tokens[i - 1].includes("=") ? specs[tokens[i - 1].slice(2)] : undefined;
      if (prev?.type === "boolean") throw bad(`${tokens[i - 1]} is a boolean flag and does not accept "${tok}"`, [`Use ${tokens[i - 1]}, ${tokens[i - 1]}=true or ${tokens[i - 1]}=false`]);
      throw bad(`Unexpected argument ${tok}`, ["Parameters are flags: --name value"]);
    }
    const eq = tok.indexOf("=");
    const name = tok.slice(2, eq < 0 ? undefined : eq);
    let inline = eq < 0 ? undefined : tok.slice(eq + 1);
    const spec = specs[name];

    if (!spec && (BOOL_FLAGS as readonly string[]).includes(name)) {
      const key = name === "dry-run" ? "dryRun" : (name as "confirm" | "full" | "insecure");
      if (inline === undefined && BOOLISH.test(tokens[i + 1] ?? "")) inline = tokens[++i];
      control[key] = inline === undefined ? true : (coerce(name, "boolean", inline) as boolean);
      continue;
    }
    if (!spec && (VALUE_FLAGS as readonly string[]).includes(name)) {
      const v = inline ?? tokens[i + 1];
      if (v === undefined || v.startsWith("-")) throw bad(`--${name} needs a value`);
      if (inline === undefined) i++;
      if (name === "fields") control.fields = v;
      else if (/^\d+$/.test(v)) control.limit = Number(v);
      else throw bad(`--limit expects a non-negative integer (0 = all), got "${v}"`);
      continue;
    }
    if (!spec) throw bad(`Unknown flag --${name}`, [`Valid flags: ${valid().join(" ")} (--help always allowed)`]);

    let value = inline;
    if (value === undefined) {
      if (spec.type === "boolean" && !BOOLISH.test(tokens[i + 1] ?? "")) value = "true";
      else value = tokens[++i];
    }
    if (value === undefined || (inline === undefined && spec.type === "string" && value.startsWith("-"))) throw bad(`--${name} needs a value`, inline === undefined ? [`Use --${name}=<value> for a value starting with -`] : []);

    if (spec.kind === "path") {
      if (name in bound && bound[name] !== value) throw bad(`--${name} conflicts with path value ${bound[name]}`);
      out.path[name] = value;
    } else if (spec.kind === "query" || spec.kind === "form") {
      (out[spec.kind][name] ??= []).push(value);
    } else if (spec.kind === "body") {
      if (out.body !== undefined) throw bad("--body given more than once");
      out.body = bodyValue(value);
    } else {
      if (name in out.fields) throw bad(`--${name} given more than once`);
      out.fields[name] = coerce(name, spec.type, value);
    }
  }

  if (!out.path.realm && specs.realm?.kind === "path" && defaultRealm) out.path.realm = defaultRealm;
  const hasBody = out.body !== undefined || Object.keys(out.fields).length > 0;
  const missing = Object.entries(specs)
    .filter(([k, s]) => s.required && (s.kind === "path" ? !out.path[k] : s.kind === "body" ? !hasBody : s.kind !== "field" && !out[s.kind][k]))
    .map(([k]) => k);
  if (missing.length) {
    throw bad(
      `Missing required flag${missing.length > 1 ? "s" : ""}: ${missing.map((m) => `--${m}`).join(", ")}`,
      missing.includes("realm") ? ["Set KEYCLOAK_REALM for a default realm, or pass --realm <name>"] : [],
    );
  }
  return out;
}
