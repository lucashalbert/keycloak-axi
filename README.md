# keycloak-axi

Agent-ergonomic ([AXI](https://github.com/kunchenguid/axi)) CLI for the [Keycloak Admin REST API](https://www.keycloak.org/docs-api/latest/rest-api/index.html). One generic engine builds the command tree from the bundled API reference, mapping every documented path and method (GET, POST, PUT, DELETE): realms, clients, client scopes and protocol mappers, users, groups, roles and role mappings, sessions, events, identity providers, organizations, authentication flows and more. Output is [TOON](https://toonformat.dev/): compact, with counts, truncation notes and next-step hints.

## Install

```sh
npx -y keycloak-axi            # dashboard
npm i -g keycloak-axi          # or install globally
```

Agent integration (pick either): `keycloak-axi setup hooks` (session-start dashboard for Claude Code, Codex, OpenCode) or `npx skills add lucashalbert/keycloak-axi --skill keycloak-axi`.

## Configure

Environment variables, or `KEY=VALUE` lines in `~/.config/keycloak-axi/config` (or the file named by `KEYCLOAK_AXI_CONFIG`). Environment wins over the file.

| Variable | Meaning |
| --- | --- |
| `KEYCLOAK_URL` | Base URL, such as `https://sso.example.com` (include a `/auth` context path if your server has one) |
| `KEYCLOAK_TOKEN` | Bearer access token (wins over client credentials) |
| `KEYCLOAK_CLIENT_ID` + `KEYCLOAK_CLIENT_SECRET` | Service-account client; a `client_credentials` token is fetched per run |
| `KEYCLOAK_AUTH_REALM` | Realm that issues that token (default `master`) |
| `KEYCLOAK_REALM` | Default for the `{realm}` path segment |
| `KEYCLOAK_INSECURE` | `1` to skip TLS verification (or pass `--insecure`); prefer `NODE_EXTRA_CA_CERTS=<ca.pem>` for a private CA |

The service account needs the admin roles for what you call (for example `realm-management` `view-users`, `manage-users`). Password grants are not implemented. Secrets are never printed: `--dry-run` redacts the token and secret-like fields (password, secret, token, credential, key, `value`).

## Use

```sh
keycloak-axi ls                                                # resources under /admin/realms/{realm} (offline)
keycloak-axi ls / --grep role-mappings                         # search paths
keycloak-axi get /admin/realms/{realm}/users --search alice    # {realm} defaults to KEYCLOAK_REALM
keycloak-axi get /admin/realms/demo/clients --fields id,clientId,enabled
keycloak-axi create /admin/realms/{realm}/users --help         # flags, body fields, returns
keycloak-axi create /admin/realms/{realm}/users --username bob --enabled --dry-run
keycloak-axi create /admin/realms/{realm}/users --username bob --enabled --body @user.json --confirm
keycloak-axi delete /admin/realms/{realm}/users/{user-id} --user-id <id> --confirm
```

Verbs: `get`=GET, `create`=POST, `set`=PUT, `delete`=DELETE. Writes are opt-in: `create`, `set` and `delete` exit 2 without `--confirm`; preview any call with `-n`/`--dry-run` (prints method, URL and body, sends nothing).

- Path placeholders (`{realm}`, `{user-id}`) are flags (`--user-id <id>`), or put the value in the path.
- Query and form parameters are flags named as documented (`--search`, `--briefRepresentation true`). Repeat a flag for multi-value parameters.
- Bodies: `--body <json>` or `--body @file.json`; text that is not JSON is sent as a JSON string (for endpoints that take a bare id). Scalar fields of the body's representation are flags too (`--username bob --enabled --notBefore 0`), typed from the reference and merged over `--body`. A field named like a path or query parameter is set through `--body`.
- Output: lists default to 4 columns (id-like first); `--fields a,b|all` picks columns, `--limit N` (default 100, `0` = all) limits rows locally, `--full` disables text truncation. Lists with a documented `/count` sibling (users, groups, organizations, members) show the server-side total; page with `--first`/`--max`. An endpoint's own parameter with one of these names (`fields` on authz policies) wins.
- `create` answers `created: <id>` from the `Location` header; deleting something already gone (HTTP 404 other than a missing realm) exits 0 as a `no-op`.
- Unknown flags, bad values, missing required flags and unconfirmed writes exit 2 with the valid flags listed; API errors exit 1 with the server message and a hint.

## API reference

`src/apidoc.json` is parsed from the documented HTML reference (`https://www.keycloak.org/docs-api/latest/rest-api/index.html`, fetched 2026-12-04): 415 methods (210 GET, 88 POST, 54 PUT, 63 DELETE) and 120 representations. Refresh it with `npm run update-schema [-- <url-or-file>]`.

The OpenAPI files (`openapi.json`/`openapi.yaml`) are a preview, so they are not used. Gaps in the documented reference, and how they are handled:

- Query and form parameters carry no types; values are sent as given and the server validates them. Representation fields are typed, so body-field flags are checked locally.
- 76 methods have no summary; their help says `(undocumented)`.
- Some bodies are typed only as `[string]`, `[AnyType]` or `[file]` (realm import, partial import, organization members, localization); pass them with `--body`.
- Sibling templates name one position differently (`/authentication/flows/{flowAlias}/...` vs `/authentication/flows/{id}`); a literal value resolves to the template that has the requested method.
- Only `/admin/realms...` paths are documented; undocumented admin endpoints (such as `/admin/serverinfo`) are not reachable.

Checked end to end against throwaway `quay.io/keycloak/keycloak` containers (`start-dev`), reads and `--confirm` writes: realms, events config, clients, client scopes and protocol mappers, default client scopes, realm roles and role mappings, groups and membership, users (create with credentials, search, count, paging, password reset, logout), sessions and session stats after a real login, login and admin events, identity providers and their mappers, then deletes (a second delete is a no-op).

- Keycloak 26.4: everything passes with both bearer and client-credentials auth.
- Keycloak 26.8.2: everything passes with a bearer token, but the server answers 401 to service-account (client-credentials) tokens on every admin endpoint, and token introspection reports them inactive. The same raw REST calls show this without keycloak-axi, so it is a server-side change; use `KEYCLOAK_TOKEN` there.
- Output shows whatever the server sent; for example `client-session-stats` counts come back as strings.

## Releases

`.github/workflows/release.yml` publishes to npm when a `v<version>` tag matching `package.json` is pushed (lint, build, test, then `npm publish` with provenance via trusted publishing; no npm token is stored). One-time setup on npmjs.com: package settings -> Trusted Publisher -> GitHub Actions, repository `lucashalbert/keycloak-axi`, workflow `release.yml`. To release: bump `package.json` and `src/version.ts` (a test keeps them equal), merge, then push the tag (`v0.1.0` for the first release). PR titles and commits are checked with commitlint (Conventional Commits).

## Development

```sh
npm install
npm run lint                  # type-check src, tests and scripts
npm test                      # fake Keycloak server; every documented endpoint is sent once; needs openssl
npm run build                 # tsc, copies the reference into dist
npm run build:skill           # regenerate skills/keycloak-axi/SKILL.md (-- --check in CI)
KEYCLOAK_LIVE=1 KEYCLOAK_AXI_CONFIG=<file> npm test   # opt-in read-only (GET) smoke test against a real server
```

BSD-3-Clause
