import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.js";

export type Seen = { method: string; url: string; path: string; auth?: string; type?: string; body: string };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Handler = (seen: Seen) => Reply;

/** Fake Keycloak: routes are "METHOD /path" (query ignored); unmatched routes answer `fallback` or 404. Records every request. */
export async function fakeServer(routes: Record<string, Handler | unknown>, opts: { tls?: boolean; fallback?: Handler } = {}) {
  const seen: Seen[] = [];
  const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = req.url!;
      const s: Seen = { method: req.method!, url, path: url.split("?")[0], auth: req.headers.authorization, type: req.headers["content-type"], body };
      seen.push(s);
      const route = routes[`${s.method} ${s.path}`];
      const out: Reply = typeof route === "function" ? (route as Handler)(s) : route !== undefined ? { body: route } : (opts.fallback?.(s) ?? { status: 404, body: { error: "HTTP 404 Not Found" } });
      res.statusCode = out.status ?? 200;
      for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
      res.end(out.body === undefined || out.body === null ? "" : typeof out.body === "string" ? out.body : JSON.stringify(out.body));
    });
  };
  let server: http.Server;
  if (opts.tls) {
    const dir = mkdtempSync(join(tmpdir(), "kca-"));
    const [key, crt] = [join(dir, "k.pem"), join(dir, "c.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-subj", "/CN=localhost", "-days", "2"], { stdio: "ignore" });
    server = https.createServer({ key: readFileSync(key), cert: readFileSync(crt) }, handle);
  } else server = http.createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    url: `${opts.tls ? "https" : "http"}://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Run the CLI in-process; returns stdout and exit code. */
export async function run(argv: string[], env: Record<string, string> = {}) {
  let out = "";
  process.exitCode = undefined;
  await main({ argv, stdout: { write: (s: string) => (out += s) }, env: { KEYCLOAK_AXI_CONFIG: "/nonexistent", ...env } });
  const code = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out, code };
}
