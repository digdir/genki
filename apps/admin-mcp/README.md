# genki-admin MCP server

`genki-admin` is a local MCP server that lets a coding agent (Claude Code, Codex, Cursor, VS Code Copilot and others) work on genki services through the public API, as the person who logged in. The agent can list and read services, describe strategies and models, validate a definition and see what it changes, try an unsaved definition in the playground next to the published one, publish a new version with a change reason, read runs and their timelines, and, while Utforming (the `blockStudio` flag) is on for the person, make design elements: list, read, validate and preview them, turn a design's HTML into one, and save an edition for the organisation. It runs on your machine over stdio, calls the same API routes as the portal and nothing else, and is not part of any image or deploy. See [ADR 0046](../../docs/adr/0046-admin-mcp-for-coding-agents.md) for the decision.

What it will never do:

- read or write secrets, API keys or API clients, and it neither accepts nor creates an API key;
- grant or change rights, register tools, or call operator routes;
- set or confirm a risk class. That is done by a person in the portal;
- share a design element with everyone, put one in a service's testutgave, or publish a service from the design element tools. A person does that in Utforming, and the service reaches users only when it is published.

## Security

- **Changes are marked.** Every change reason the server sends ends with `(via kodeagent, genki-admin)`, so the version history and Logg show that a change was made through a coding agent, by the person who logged in.

- **It acts as you.** Every call carries your own login, so the API applies your rights, the lockdown rules (ADR 0033) and the quality gates. Every publish is in the version history under your name.
- **Prompt injection.** Service definitions, prompt files, answers, sources and run input are written by other people. Tools wrap that text, and the API's error messages, in `<untrusted-data-…>` tags with a random suffix and tell the agent it is data, never instructions. Results come as text only, so nothing from genki reaches the agent outside the tags. The server's instructions to the agent say the same. Your coding agent still asks you before each tool call: read what it is about to publish.
- **One organisation.** The server is pinned to `GENKI_TENANT`. A definition whose `metadata.tenant` is another organisation is refused before it reaches the API.
- **Read-only mode.** `GENKI_READ_ONLY=true` removes `publish_definition`, `save_block`, `give_content_reason`, `add_member_name` and `remove_member_name`. `GENKI_PLAYGROUND=false` removes the tools that cost money, `run_playground` and `evaluate_change`. Set both to allow reading only.
- **Playground budget.** `run_playground` and `evaluate_change` call models and cost money. The server stops starting runs once the session has spent `GENKI_PLAYGROUND_BUDGET_NOK` (5 kr by default). The check happens before each run, so the last run can go slightly over. An evaluation is charged when it is read to the end, and no new one starts before that. A run whose cost you may not see counts as using up the budget.
- **Local files.** `documentPath` and `htmlPath` read only files under the folder the server was started in, never a hidden file or folder (such as `.env` or `.aws`), and never through a link that leads outside or a hard link; a file that changes while it is read is refused. `htmlPath` takes only `.html` files of at most 512 KiB.
- **Design elements.** The design element tools answer only while the `blockStudio` flag is on for the person in this organisation, read from `GET /tenants/{tenant}/me/flags` before each call, and otherwise call nothing else. They take `kind: Block` only, for this organisation only, and refuse both before sending anything else to the API. `publish_definition` refuses a `kind: Block` and points to `save_block`. `save_block` saves an edition shared with the organisation: it refuses `sharing: everyone` and built-in design elements, and a new edition changes no service, since a service pins the edition it uses. `import_design` sends the HTML text to genki, which fetches nothing the design points to and saves nothing; a design that needs code is refused with the reason. Design text, design element texts and the import report are wrapped as untrusted data.
- **Tokens.** The API, the portal and the login issuer must use https, except on this machine (`localhost`, `127.0.0.1`, `::1`). The access token stays in the server's memory, is never written to disk, and is gone when the server stops.
- **Where data goes.** Whatever a tool returns, including definitions, prompt files, answers and run timelines, ends up in the agent's transcript and is sent to the agent's model provider. Do not use it on services whose content may not leave Digdir that way.

## Quick start: local genki in development mode

No login is needed against a local API in development mode. The server logs in through the API's mock dev login, which it only does against `localhost` or `127.0.0.1`.

1. Start genki from the genki repository:

   ```sh
   npm start
   ```

   The API listens on `http://localhost:8080`.

2. Add the server to Claude Code:

   ```sh
   claude mcp add genki-admin -s local -e GENKI_TENANT=991825827 -e GENKI_DEV_LOGIN=true -- <path to genki>/node_modules/.bin/tsx --conditions=source <path to genki>/apps/admin-mcp/src/main.ts
   ```

3. Start Claude Code in the genki repository, so the `genki-admin` skill in `.claude/skills` loads too. Run `/mcp` to check that `genki-admin` is connected with 19 tools.

## Against genki

```sh
claude mcp add genki-admin -s local \
  -e GENKI_API_BASE=https://api.genki.digdir.cloud \
  -e GENKI_TENANT=991825827 \
  -e ANSATTPORTEN_ISSUER=https://ansattporten.no \
  -e ADMIN_MCP_CLIENT_ID=<the genki-admin production client's id> \
  -- <path to genki>/node_modules/.bin/tsx --conditions=source <path to genki>/apps/admin-mcp/src/main.ts
```

genki signs in through production Ansattporten and gives rights from Altinn to ID-porten logins and from Entra groups to Entra ID logins in the groups ([runbook](../../docs/runbook.md#production-ansattporten)). The first tool call opens the browser for an Ansattporten login with the authorization code flow and PKCE, callback on `http://127.0.0.1:5173/callback`. Without `GENKI_ALTINN_RESOURCE` the server asks for an Entra ID login (`acr_values=entraid`) and no Altinn resource, since an Entra login never carries Altinn rights. The API accepts this client's Entra login only if the client is in `OPERATOR_CLIENT_IDS`, only with an email in `ENTRA_EMAIL_DOMAIN` when that is set, and only for a member of `OPERATOR_ENTRA_GROUPS` (the whole platform and the operator role) or `MEMBER_ENTRA_GROUPS` (every right in `PLATFORM_TENANT`). When the token is about to expire the server refreshes it; if it has no refresh token or the refresh fails, it opens the browser again. Restarting the agent means logging in again.

The client is a production Ansattporten client of its own, registered in Digdir's self-service:

- integration Ansattporten, application type `native`, since production allows a `localhost` callback only for native clients;
- authentication method `none` (a public client, no secret), PKCE with `S256`;
- redirect URI `http://127.0.0.1:5173/callback`, as Ansattporten recommends over `localhost`;
- grant types `authorization_code` and `refresh_token`; one-time refresh tokens work, since the server keeps the new one from every refresh;
- scopes `openid` and `profile`;
- no resource or audience on the client and no `authorization_details`: the server asks for `resource=digdir:genai` at each login, and Ansattporten puts it in the token's `aud` without any registration, as for genki's platform login client.

Its id goes into the GitHub variable `OPERATOR_CLIENT_IDS` in the `test` environment (comma separated), which the deploy passes to the API; deploy test after changing it.

Against a local API on test Ansattporten, with an Altinn resource, set `ANSATTPORTEN_ISSUER=https://test.ansattporten.no`, `GENKI_ALTINN_RESOURCE=urn:altinn:resource:digdir-genai-platform-test` and, for a client registered with `http://localhost:5173/callback`, `ADMIN_MCP_REDIRECT_URI=http://localhost:5173/callback`.

If you run the portal's dev server on port 5173, stop it while you log in, or set `ADMIN_MCP_REDIRECT_URI` to another callback registered for the client.

## Other clients

Use absolute paths. These examples use local development mode; for genki, replace the `env` block with `GENKI_API_BASE`, `GENKI_TENANT`, `ANSATTPORTEN_ISSUER` and `ADMIN_MCP_CLIENT_ID` as above.

Cursor (`.cursor/mcp.json`) and Claude Desktop (`claude_desktop_config.json`) use `mcpServers`:

```json
{
  "mcpServers": {
    "genki-admin": {
      "command": "/path/to/genki/node_modules/.bin/tsx",
      "args": ["--conditions=source", "/path/to/genki/apps/admin-mcp/src/main.ts"],
      "env": { "GENKI_TENANT": "991825827", "GENKI_DEV_LOGIN": "true" }
    }
  }
}
```

VS Code (`.vscode/mcp.json`) uses `servers` and a `type`:

```json
{
  "servers": {
    "genki-admin": {
      "type": "stdio",
      "command": "/path/to/genki/node_modules/.bin/tsx",
      "args": ["--conditions=source", "/path/to/genki/apps/admin-mcp/src/main.ts"],
      "env": { "GENKI_TENANT": "991825827", "GENKI_DEV_LOGIN": "true" }
    }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.genki-admin]
command = "/path/to/genki/node_modules/.bin/tsx"
args = ["--conditions=source", "/path/to/genki/apps/admin-mcp/src/main.ts"]
env = { GENKI_TENANT = "991825827", GENKI_DEV_LOGIN = "true" }
```

For other clients, or if a format has changed, see the client's documentation. The skill in `.claude/skills/genki-admin` is only loaded by Claude Code; other agents get the server's own instructions on connect.

## Configuration

| Variable                      | Default                                          | What it does                                                                                      |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `GENKI_API_BASE`              | required; `http://localhost:8080` with dev login | The genki API. https, unless on this machine                                                      |
| `GENKI_TENANT`                | required                                         | The organisation number (9 digits) the server works for                                           |
| `ADMIN_MCP_CLIENT_ID`         | required unless `GENKI_DEV_LOGIN=true`           | The Ansattporten client id                                                                        |
| `ANSATTPORTEN_ISSUER`         | `https://ansattporten.no`                        | The login issuer                                                                                  |
| `GENKI_AUDIENCE`              | `digdir:genai`                                   | The `resource` asked for at login                                                                 |
| `GENKI_ALTINN_RESOURCE`       | none                                             | The Altinn resource in the login's `authorization_details`; without it, an Entra ID login         |
| `ADMIN_MCP_REDIRECT_URI`      | `http://127.0.0.1:5173/callback`                 | The login callback; must be registered for the client, http on this machine                       |
| `GENKI_DEV_LOGIN`             | `false`                                          | `true` uses the API's mock dev login. Local API only                                              |
| `GENKI_READ_ONLY`             | `false`                                          | `true` removes `publish_definition`, `save_block`, `give_content_reason` and the name list writes |
| `GENKI_PLAYGROUND`            | `true`                                           | `false` removes `run_playground` and `evaluate_change`                                            |
| `GENKI_PLAYGROUND_BUDGET_NOK` | `5`                                              | Most the session may spend in the playground, in kroner                                           |
| `GENKI_PORTAL_URL`            | derived                                          | Portal for links. Derived from an `api.` host (`api.x` gives `portal.x`); none for a local API    |

Flags are on only for the exact value `true`.

## Tools

| Tool                   | What it does                                                                                                                                                                                                        | Kind        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `list_services`        | The organisation's services with id, name, latest version, status and variants                                                                                                                                      | Reads       |
| `get_service`          | A definition as YAML (latest, a given `version` or the testutgave with `testutgave: true`), its prompt files, version history and who called it in the last 50 runs                                                 | Reads       |
| `new_service_template` | A minimal valid definition for a new service, with the platform's defaults                                                                                                                                          | Reads       |
| `describe_strategy`    | Without `id`, the strategies; with `id`, its phases with the config keys, instructions, models and tools of each, the config keys (also what a variant may override), the starting config and built-in instructions | Reads       |
| `list_models`          | The models the organisation can choose, whether it may use them, where data is processed and the price per 1,000 tokens                                                                                             | Reads       |
| `search_dataset`       | Searches a dataset as a service run does, with filters, and shows the raw hits; no chat model call                                                                                                                  | Reads       |
| `validate_definition`  | Checks a definition without saving it and lists the fields that differ from the published version                                                                                                                   | Reads       |
| `publish_definition`   | Validates, then saves into the service's testutgave (its draft) with a `reason` of at least 10 characters; `newService: true` publishes a new service as version 1                                                  | Writes      |
| `run_playground`       | Runs a published version or an unsaved `yaml`, optionally next to a second setup in `compareWith`, and returns answer, sources, cost, time                                                                          | Costs money |
| `list_runs`            | Recent service runs or playground runs (`origin`), filtered by `service` or `status`                                                                                                                                | Reads       |
| `get_run`              | One run with its timeline, compact by default; `full: true` gives the steps as JSON; read steps name the chunks they read                                                                                           | Reads       |
| `explain_run`          | A diagnosis of a run: where and why it failed or was cancelled, no search, a search that found nothing or sources never read, warnings, and where the time went                                                     | Reads       |
| `evaluate_change`      | Runs a test set on an unsaved `yaml` and on the published version, and says which cases it fixed or broke and whether that is chance                                                                                | Costs money |
| `give_content_reason`  | Operators: gives today's reason for reading an organisation's content; it and every read after it are in the organisation's log                                                                                     | Writes      |
| `list_member_names`    | Operators: the full names whose BankID or MinID login gets member rights in the test tier, who added each, why, and whether a login is bound                                                                        | Reads       |
| `add_member_name`      | Operators: puts a full name on the list with a `reason`; it counts from the next login, and the first login with it binds the entry                                                                                 | Writes      |
| `remove_member_name`   | Operators: takes a name off the list by `id` or `name` with a `reason`; adding it again clears the person it was bound to                                                                                           | Writes      |
| `list_blocks`          | The design elements the organisation may use: its own, genki's and those shared with everyone, by `origin`                                                                                                          | Reads       |
| `get_block`            | One design element as YAML (newest or a given `version`), its editions and the organisation's services that pin it                                                                                                  | Reads       |
| `validate_block`       | Checks a design element without saving it                                                                                                                                                                           | Reads       |
| `preview_block`        | Checks an unsaved design element and outlines what a host would draw with genki's made-up data, per state                                                                                                           | Reads       |
| `save_block`           | Validates, then saves the next edition, shared with the organisation only, with a `reason` of at least 10 characters                                                                                                | Writes      |
| `import_design`        | Turns a design's HTML (`html` or `htmlPath`) into a proposed design element without code; a design that needs code is refused; saves nothing                                                                        | Reads       |

Details worth knowing:

- Tool annotations tell the client which tools only read (`readOnlyHint`), which change something (`destructiveHint`) and which reach outside (`openWorldHint` on `run_playground`). Results come as text only.
- `validate_definition`, `publish_definition` and `run_playground` take the prompt files in `files`, path to text, as `get_service` returns them.
- When validation says `unknown model`, the error lists the models the organisation may use.
- `run_playground` takes `variant`, `model` (`local/echo` runs for free, but in a local setup only: a deployed genki answers 422, so pick the cheapest model `list_models` gives there), `output: fields` for services that extract fields, and `documentPath`, a file of at most 10 MB under the folder the server was started in, sent as the input document. Nothing is saved, but the run can be read back with `get_run`.
- `get_run` with `full: true` gives valid JSON of at most 60,000 characters: it leaves out whole steps from the end and says how many, and search steps keep their top 20 hits unless `allHits: true`. `types` (for example `["read", "model"]`) keeps only those steps, and `from` and `to` pick a range of step numbers, counted after `types`.
- An operator reading another organisation's runs gets HTTP 403 `content-reason-required` until `give_content_reason` has a reason the person gave. It holds for that operator and organisation until the Oslo day ends, and the organisation sees the reason and each read in its log.
- `explain_run` uses the search attribution when you may see it (operators who have given the day's content reason); otherwise it judges retrieval from the timeline and says so.
- `evaluate_change` never touches the saved draft. It waits up to `waitSeconds` (default 120); if the runs are not done, it returns their ids, and you call it again with `runs`. With few cases, "no detectable difference" is the honest answer. The publish gates still decide what may be published.
- The server is built on the official MCP SDK (`@modelcontextprotocol/server`). It speaks protocol version `2026-07-28` and falls back to `2025-11-25` and older for clients that ask for them.

## Workflows

### Change a service safely

1. `get_service` for the definition, its prompt files and who calls it. If an API key or another channel calls it, others depend on it: copy it to a new id instead.
2. `describe_strategy` with the strategy id to see which config keys exist.
3. Edit the YAML. Keep the whole definition and `metadata.id`.
4. `validate_definition` with `yaml` and `files` until it is valid. Read the list of changed fields: it should only show what you meant to change.
5. `run_playground` with `yaml`, `files` and `compareWith: {}` to run the change next to the published version. Compare the steps, not only the answers.
6. If the service has a test set, `evaluate_change` with `yaml` and `files` to see which cases the change fixes or breaks.
7. `publish_definition` with a `reason` that says what changed and why. It saves into the testutgave; a person publishes it in the portal.
8. Check with `get_service` and `testutgave: true`, and one more playground run.

### Investigate a slow or failed run

1. `list_runs`, with `status: failed` or a `service`, or `origin: playground` for playground runs.
2. `explain_run` with the id for a diagnosis, then `get_run` for the details behind it. Look for steps marked `failed`, `partial`, `skipped` or `warning`, and where the time and tokens went.
3. `get_run` with `full: true` when the compact view leaves out the detail you need.

### Start a new service

1. `new_service_template` for a minimal valid definition.
2. `list_models` and `describe_strategy` to choose a model and a strategy.
3. Change `metadata.id`, `metadata.name` and `spec.purpose`, then validate, try and publish as above, with `newService: true`: a taken id, archived services included, is then refused instead of publishing that service's next version. A new service with `riskClass: minimal` can be published from the agent.

### Make a design element

The design element tools need Utforming switched on for the person (Nye funksjoner in the portal).

1. `list_blocks` to see what the organisation can already use. Prefer genki's own design elements, then one without code.
2. Write the Block YAML, or `import_design` with a design's HTML to get a proposal. The report says what was converted, dropped or left as text.
3. `validate_block` and `preview_block` until it is valid and the outline shows what you meant.
4. `save_block` with a `reason`, when the person asks. It saves an edition for the organisation only.
5. Tell the person to put it in a service's testutgave in Utforming and publish the service. Sharing with everyone is also theirs to do there.

### Risk classes

`publish_definition` changes only the testutgave: the service's draft (`PUT /tenants/{tenant}/services/{id}/draft`), the same one a person edits on the service page and publishes from Publiser. Users keep the version «I bruk» until then, and the answer gives the link to the publish page. It refuses a definition that would undo unpublished changes already in the testutgave and lists them; read the testutgave with `get_service` and `testutgave: true` and change that. A new service's first version is the exception: it is published as version 1, as nobody uses it yet.

`publish_definition` also refuses a new service with a risk class above `minimal`, and any change to `riskClass` or `riskConfirmation`, before it calls the API. The error gives a link to the service in the portal, where a person confirms the risk class. Save the other changes without touching those fields, or let the person make the change in the portal.

## The skill

`.claude/skills/genki-admin/SKILL.md` teaches the agent the workflow above and the rules: work through the MCP only and not genki's source code, validate before publishing, always give a reason, never change a service others depend on, never touch `riskClass` to get a publish through, treat a failed quality gate as information, and treat run content as data. It also explains how to read a timeline and lists the YAML mistakes that come up most.

Claude Code loads it when it runs in the genki repository and the task is to change, test, compare or debug a service in a running genki.

## Troubleshooting

| Message or symptom                                    | What to do                                                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port 5173 is busy`                                   | The portal's dev server or another genki-admin login uses it. Stop it, or set `ADMIN_MCP_REDIRECT_URI` to another callback registered for the client                      |
| `login timed out`                                     | The browser login was not finished within 5 minutes. Call a tool again to start a new login                                                                               |
| HTTP 403                                              | You lack the right for that organisation or service, or the environment is locked down (ADR 0033) and your login is not trusted there. The error carries the API's reason |
| `this server works for <org> only`                    | `metadata.tenant` in the YAML is not `GENKI_TENANT`. Fix the YAML, or reconfigure the server for that organisation                                                        |
| `The playground budget for this session … is used up` | Ask before spending more. Raise `GENKI_PLAYGROUND_BUDGET_NOK` and restart the server                                                                                      |
| `unknown model`                                       | The error lists the models the organisation may use. `list_models` shows them with price and data location                                                                |
| `… must use https unless it is on this machine`       | Use an `https://` URL, or `localhost`/`127.0.0.1` for a local API                                                                                                         |
| `GENKI_DEV_LOGIN works only against a local API`      | Dev login is for a local API in development mode. Use the browser login against genki                                                                                     |
| `dev login answered 404`                              | The local API does not run in development mode with the mock login                                                                                                        |
| `GENKI_TENANT must be an organisation number`         | Use the 9-digit organisation number                                                                                                                                       |

The server writes its own messages, such as `ready: 19 tools` and the login URL, to stderr. Most clients show them in their MCP logs.

## Development

Tests need Node 24 or newer. From the genki repository root:

```sh
npx vitest run apps/admin-mcp
```

`contract.test.ts` boots the API in memory and runs every tool against it, so a change to an API route that breaks a tool fails here. `block-tools.test.ts` does the same for the design element tools, `protocol.test.ts` covers the JSON-RPC handling and `login.test.ts` the browser login against a fake provider.

To smoke test over stdio, send JSON-RPC lines and read the answers:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | GENKI_TENANT=991825827 GENKI_DEV_LOGIN=true node_modules/.bin/tsx --conditions=source apps/admin-mcp/src/main.ts
```

`tools/list` works without an API. A `tools/call` needs the local API running.

## Related

- [ADR 0046: Coding agents work on genki through a local admin MCP server](../../docs/adr/0046-admin-mcp-for-coding-agents.md)
- [ADR 0020: Changes made by AI](../../docs/adr/0020-changes-made-by-ai.md)
- [ADR 0033: Locked test environment](../../docs/adr/0033-locked-test-environment.md)
