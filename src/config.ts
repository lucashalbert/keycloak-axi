import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Config = {
  url?: string;
  /** Default for the {realm} path segment. */
  realm?: string;
  /** Static bearer token (wins over client credentials). */
  token?: string;
  clientId?: string;
  clientSecret?: string;
  /** Realm that issues client-credentials tokens. */
  authRealm: string;
  insecure: boolean;
};

export const CONFIG_HELP = [
  "Set KEYCLOAK_URL and either KEYCLOAK_TOKEN (bearer) or KEYCLOAK_CLIENT_ID + KEYCLOAK_CLIENT_SECRET (service account; token from KEYCLOAK_AUTH_REALM, default master)",
  "Set KEYCLOAK_REALM for the default {realm}; or put those KEY=VALUE lines in ~/.config/keycloak-axi/config (override with KEYCLOAK_AXI_CONFIG=<file>)",
];

function readEnvFile(file: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** Environment variables override the config file; empty values count as unset. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file = env.KEYCLOAK_AXI_CONFIG ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "keycloak-axi", "config");
  const merged = { ...readEnvFile(file), ...env };
  const e = (k: string) => merged[k] || undefined;
  return {
    url: e("KEYCLOAK_URL")?.replace(/\/+$/, "").replace(/\/admin$/, ""),
    realm: e("KEYCLOAK_REALM"),
    token: e("KEYCLOAK_TOKEN")?.replace(/^Bearer\s+/i, ""),
    clientId: e("KEYCLOAK_CLIENT_ID"),
    clientSecret: e("KEYCLOAK_CLIENT_SECRET"),
    authRealm: e("KEYCLOAK_AUTH_REALM") ?? "master",
    insecure: /^(1|true|yes)$/i.test(e("KEYCLOAK_INSECURE") ?? ""),
  };
}

export const hasAuth = (c: Config) => !!(c.token || (c.clientId && c.clientSecret));
