import { AxiError, installSessionStartHooks, runAxiCli, sessionStartHookStatus, type InstallSessionStartHooksOptions } from "axi-sdk-js";
import { loadConfig } from "./config.js";
import { callCommand, homeCommand, lsCommand } from "./run.js";
import { VERBS } from "./schema.js";
import { VERSION } from "./version.js";

export const DESCRIPTION =
  "Agent ergonomic CLI for the Keycloak Admin REST API (paths, methods and parameters from the documented API reference). Prefer this over raw curl or kcadm.sh.";

export const TOP_HELP = `usage: keycloak-axi [command] [args] [flags]
commands[6]:
  (none)=dashboard, get <path>, create <path>, set <path>, delete <path>, ls [path], setup hooks
verbs: get=GET, create=POST, set=PUT, delete=DELETE (create/set/delete change the server: they need --confirm; preview with --dry-run)
flags[8]:
  --<param> <value> (path placeholders and query parameters), --body <json|@file>, --<field> <value> (scalar body fields), -n/--dry-run, --confirm, --fields a,b|all, --limit N, --full, --insecure
config (env or KEY=VALUE file):
  KEYCLOAK_URL, KEYCLOAK_TOKEN (bearer) or KEYCLOAK_CLIENT_ID + KEYCLOAK_CLIENT_SECRET (client credentials), KEYCLOAK_AUTH_REALM (token realm, default master), KEYCLOAK_REALM (default {realm}), KEYCLOAK_INSECURE=1, KEYCLOAK_AXI_CONFIG (file)
examples:
  keycloak-axi
  keycloak-axi ls / --grep session
  keycloak-axi get /admin/realms/{realm}/users --search alice --fields id,username,email
  keycloak-axi create /admin/realms/{realm}/users --help
  keycloak-axi create /admin/realms/{realm}/users --username bob --enabled --dry-run
`;

const LS_HELP = `usage: keycloak-axi ls [path] [--all] [--grep <text>]
Browse the bundled API reference offline: sub-paths of <path> (default /admin/realms/{realm}) with the verbs each supports.
--all lists every nested path; --grep filters nested paths by path/summary.
examples:
  keycloak-axi ls /admin/realms/{realm}/users/{user-id}
  keycloak-axi ls / --grep role-mappings
`;

const SETUP_HELP = `usage: keycloak-axi setup hooks
Install or repair agent SessionStart hooks (Claude Code, Codex, OpenCode) so each session starts with the dashboard.
`;

type MainOptions = { argv?: string[]; stdout?: { write: (s: string) => unknown }; env?: NodeJS.ProcessEnv };

/** Install hooks and report what is actually present afterwards; never claims success it did not verify. */
export function setupHooks(options: InstallSessionStartHooksOptions = {}) {
  const errors: string[] = [];
  installSessionStartHooks({ ...options, onError: (m) => errors.push(m) });
  let status;
  try {
    status = sessionStartHookStatus(options);
  } catch {
    throw new AxiError("No hooks installed: not running from an installed keycloak-axi binary", "VALIDATION_ERROR", ["Install with `npm i -g keycloak-axi`, then run `keycloak-axi setup hooks`"]);
  }
  const agents = { "Claude Code": status.claude, Codex: status.codex, OpenCode: status.opencode };
  const installed = Object.entries(agents).filter(([, a]) => a.installed).map(([n]) => n);
  if (errors.length || installed.length === 0) {
    throw new AxiError(`Hooks not fully installed${installed.length ? ` (installed: ${installed.join(", ")})` : ""}`, "RUNTIME_ERROR", errors.length ? errors : ["No agent hook was written"]);
  }
  return { hooks: `installed (${installed.join(", ")})`, help: ["Restart your agent session to get the dashboard at start"] };
}

export async function main(options: MainOptions = {}): Promise<void> {
  const cfg = () => loadConfig(options.env);
  const verbCmds = Object.fromEntries(Object.keys(VERBS).map((v) => [v, (args: string[]) => callCommand(v, args, cfg())]));
  await runAxiCli({
    ...(options.argv ? { argv: options.argv } : {}),
    ...(options.stdout ? { stdout: options.stdout } : {}),
    description: DESCRIPTION,
    version: VERSION,
    topLevelHelp: TOP_HELP,
    home: () => homeCommand(cfg()),
    getCommandHelp: (c) => ({ ls: LS_HELP, setup: SETUP_HELP })[c],
    commands: {
      ...verbCmds,
      ls: (args) => lsCommand(args),
      setup: (args) => {
        if (args.length !== 1 || args[0] !== "hooks") {
          throw new AxiError("Unknown setup action", "VALIDATION_ERROR", ["Run `keycloak-axi setup hooks`"]);
        }
        return setupHooks();
      },
    },
  });
}
