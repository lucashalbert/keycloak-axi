import http from "node:http";
import https from "node:https";
import { AxiError } from "axi-sdk-js";
import { CONFIG_HELP, type Config, hasAuth } from "./config.js";

export type Wire = Record<string, string[]>;
export type Req = { method: string; url: string; body?: string; type?: string };
export type Reply = { status: number; message: string; data: unknown; location?: string };

const TIMEOUT_MS = 30_000;
const SECRET = /(password|secret|token|credential)|^value$|(^|[-_])key([-_]|$)|key$/i;
/** Settings named like secrets that are not (`tokenUrl`, `accessTokenLifespan`, `passwordPolicy`, `credentialId`). */
const NOT_SECRET = /(url|uri|lifespan|timeout|enabled|type|mode|id|policy)$/i;
const isSecret = (k: string) => SECRET.test(k) && !NOT_SECRET.test(k);
const REDACTED = "<redacted>";

const form = (wire: Wire) => new URLSearchParams(Object.entries(wire).flatMap(([k, vs]) => vs.map((v) => [k, v]))).toString();

/** Query string from `query`; JSON or form body from `payload`. Arrays repeat the key. */
export function buildRequest(cfg: Config, method: string, path: string, query: Wire, payload?: { json: unknown } | { form: Wire }): Req {
  const qs = form(query);
  const url = `${cfg.url ?? "https://<KEYCLOAK_URL>"}${path}${qs ? `?${qs}` : ""}`;
  if (!payload) return { method, url };
  if ("form" in payload) return { method, url, body: form(payload.form), type: "application/x-www-form-urlencoded" };
  return { method, url, body: JSON.stringify(payload.json), type: "application/json" };
}

function redactValue(v: unknown, key = ""): unknown {
  if (key && isSecret(key)) return REDACTED;
  if (Array.isArray(v)) return v.map((x) => redactValue(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x, k)]));
  return v;
}

function redactedUrl(raw: string): string {
  const q = raw.indexOf("?");
  if (q < 0) return raw;
  const params = new URLSearchParams(raw.slice(q + 1));
  for (const [k] of params) if (isSecret(k)) params.set(k, REDACTED);
  return `${raw.slice(0, q)}?${params}`;
}

/** Request as printed by --dry-run: the bearer token and secret-like fields never leave the process. */
export function redacted(req: Req): Record<string, unknown> {
  let body: unknown;
  if (req.body !== undefined && req.type === "application/json") body = redactValue(JSON.parse(req.body));
  else if (req.body !== undefined) body = redactValue(Object.fromEntries(new URLSearchParams(req.body)));
  return { method: req.method, url: redactedUrl(req.url), authorization: `Bearer ${REDACTED}`, ...(body !== undefined ? { body } : {}) };
}

type Raw = { status: number; statusMessage: string; text: string; location?: string };

function raw(cfg: Config, req: Req, auth?: string): Promise<Raw> {
  const url = new URL(req.url);
  const secure = url.protocol === "https:";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (auth) headers.Authorization = auth;
  if (req.type) headers["Content-Type"] = req.type;
  const options: https.RequestOptions = { method: req.method, headers, timeout: TIMEOUT_MS };
  if (secure && cfg.insecure) options.rejectUnauthorized = false;
  return new Promise((resolve, reject) => {
    const r = (secure ? https : http).request(url, options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, statusMessage: res.statusMessage ?? "", text: Buffer.concat(chunks).toString("utf8"), location: res.headers.location }),
      );
    });
    r.on("timeout", () => r.destroy(new Error("request timed out")));
    r.on("error", (e: NodeJS.ErrnoException) => reject(connectionError(e, cfg)));
    r.end(req.body);
  });
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text || null;
  }
};

/** Keycloak error bodies: `{error, error_description}`, `{errorMessage, field}`, or `{errors:[...]}`. */
function messageOf(r: Raw, data: unknown): string {
  const j = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
  const nested = Array.isArray(j.errors) ? (j.errors as Record<string, unknown>[]).map((e) => e.errorMessage ?? e.message) : [];
  const parts = [r.statusMessage, j.field ? `${j.field}: ${j.errorMessage}` : j.errorMessage, j.error, j.error_description, ...nested];
  if (typeof data === "string" && r.status >= 400) parts.push(data.slice(0, 300));
  const generic = `HTTP ${r.status} ${r.statusMessage}`; // Keycloak's `{"error":"HTTP 404 Not Found"}` repeats the status line
  const texts = parts.filter((p): p is string => typeof p === "string" && !!p.trim() && p.trim() !== generic).map((p) => p.trim());
  return [...new Set(texts)].join("; ");
}

const tokens = new Map<string, Promise<string>>();

/** Bearer token: KEYCLOAK_TOKEN as is, else a client-credentials grant (cached for this process). */
export function accessToken(cfg: Config): Promise<string> {
  if (cfg.token) return Promise.resolve(cfg.token);
  const key = JSON.stringify([cfg.url, cfg.authRealm, cfg.clientId, cfg.clientSecret]); // in-memory only
  let t = tokens.get(key);
  if (!t) {
    t = fetchToken(cfg);
    tokens.set(key, t);
    t.catch(() => tokens.delete(key));
  }
  return t;
}

async function fetchToken(cfg: Config): Promise<string> {
  const req = {
    method: "POST",
    url: `${cfg.url}/realms/${encodeURIComponent(cfg.authRealm)}/protocol/openid-connect/token`,
    body: form({ grant_type: ["client_credentials"], client_id: [cfg.clientId ?? ""], client_secret: [cfg.clientSecret ?? ""] }),
    type: "application/x-www-form-urlencoded",
  };
  const r = await raw(cfg, req);
  const data = parse(r.text) as { access_token?: string } | null;
  if (r.status === 200 && typeof data?.access_token === "string") return data.access_token;
  throw new AxiError(`Token request failed: HTTP ${r.status}: ${messageOf(r, data)}`, "AUTH_ERROR", [
    `Check KEYCLOAK_CLIENT_ID/KEYCLOAK_CLIENT_SECRET, that the client has service accounts enabled, and KEYCLOAK_AUTH_REALM (${cfg.authRealm})`,
  ]);
}

export async function send(cfg: Config, req: Req): Promise<Reply> {
  if (!cfg.url || !hasAuth(cfg)) throw new AxiError("Server URL or credentials not configured", "CONFIG_ERROR", CONFIG_HELP);
  const r = await raw(cfg, req, `Bearer ${await accessToken(cfg)}`);
  const data = parse(r.text);
  return { status: r.status, message: messageOf(r, data), data, location: r.location };
}

function connectionError(e: NodeJS.ErrnoException, cfg: Config): AxiError {
  const tlsFail = /certificate|self[- ]signed/i.test(`${e.code} ${e.message}`);
  const help = tlsFail
    ? ["Trust the server CA with NODE_EXTRA_CA_CERTS=<ca.pem>, or set KEYCLOAK_INSECURE=1 (or --insecure) to skip verification"]
    : [`Check KEYCLOAK_URL (${cfg.url}) is reachable`];
  return new AxiError(`Cannot reach server: ${e.message}`, "CONNECTION_ERROR", help);
}

export function httpError(r: Reply): AxiError {
  const hint: Record<number, string> = {
    401: "Check the token (KEYCLOAK_TOKEN expires; prefer KEYCLOAK_CLIENT_ID + KEYCLOAK_CLIENT_SECRET)",
    403: "The account lacks an admin role for this call (for example realm-management view-users or manage-users)",
    404: "Check the realm and ids in the path; run `keycloak-axi ls` to browse paths",
    409: "It already exists; read it with `keycloak-axi get` or change it with `keycloak-axi set`",
  };
  return new AxiError(`HTTP ${r.status}: ${r.message}`, `HTTP_${r.status}`, hint[r.status] ? [hint[r.status]] : []);
}
