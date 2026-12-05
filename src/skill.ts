import { DESCRIPTION } from "./cli.js";

export const SKILL_DESCRIPTION =
  "Operate Keycloak through the keycloak-axi CLI - documented Admin REST API paths and methods (realms, clients, client scopes and " +
  "protocol mappers, users, groups, roles and role mappings, sessions, events, identity providers, organizations) via one generic " +
  "get/create/set/delete command with bearer or client-credentials auth. Use whenever a task touches a Keycloak server: finding or " +
  "inspecting users, clients, roles or groups, checking sessions or events, or creating, updating or deleting admin resources.";

/** Discovery stub: installed copies go stale, so guidance lives in the CLI. */
export function createSkillMarkdown(): string {
  return `---
name: keycloak-axi
description: ${JSON.stringify(SKILL_DESCRIPTION)}
user-invocable: false
---

# keycloak-axi

${DESCRIPTION}

Use keycloak-axi whenever a task touches a Keycloak server.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- \`npx -y keycloak-axi\` for a dashboard of the configured server
- \`npx -y keycloak-axi --help\` for global flags, config and the command index
- \`npx -y keycloak-axi ls / --grep <text>\` to find an API path
- \`npx -y keycloak-axi <get|create|set|delete> <path> --help\` for an endpoint's flags
`;
}
