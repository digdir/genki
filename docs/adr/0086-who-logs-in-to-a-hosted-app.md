# 0086 Who logs in to a hosted app

Status: proposed, 2026-12-04 (built against the mock login and local fakes; not yet run against production Ansattporten)

Left: an app open without login (mode `open`); a guest's own view of what genki keeps about them; letting guests use MCP or REST tools.

## Context

A hosted app (ADR 0061) lets in only people with rights in the organisation that owns it. Services such as a municipality's guide for citizens or an assistant for partners need people outside that organisation. The owner should choose that per app, by configuration, with the default as today.

## Decision

- **A hosted Client has a login mode,** `spec.login.mode` in the Client definition (`packages/identity/src/clients.ts`), set through `PUT /tenants/{tenant}/clients/{id}/login` or the whole Client. `PUT /tenants/{tenant}/clients/{id}` without `spec.login` keeps the stored one.
  - `organisation`, the default: people with rights in the owning organisation, as before.
  - `invited`: also guests the owner invites with a one-time link.
  - `anyone-with-id`: also anyone who logs in with BankID or MinID at level substantial or high, as a guest.
  - `open`, no login: refused with 400 `urn:genai:problem:login-mode-not-offered`. genki stores every conversation under a person and has no client address it can trust for a per-address limit, so an open app would be an unmetered, unaccountable model endpoint paid by the owner.
- **The guest modes need the platform login** (a hosted Client without its own `oidc`) and a limit per guest, `spec.login.guestLimit`: `questionsPerDay` (1 to 1000) and/or `krPerDay` (up to 10000). A Client with its own login client admits no guest.
- **`anyone-with-id` needs a platform operator to switch it on,** through either route: 403 `urn:genai:problem:operator-approval-needed` otherwise. One operator with a change reason in the audit log is the approval (no second person). The owner changes the limit afterwards and may switch it off.
- **Invites.** `POST /tenants/{tenant}/clients/{id}/invites` (manage-services, change reason) makes a 43-character random code, answered once in a link `https://<hostname>/auth/login?invite=<code>`. genki keeps its SHA-256, the reason, who made it, when it expires (1 to 30 days, 7 by default) and an optional end date for the guest. The BFF forwards `invite` to the login host only for an app in a guest mode, and keeps it in the sealed login cookie. The first login through it binds the person and uses the invite in one transaction (`app_invites` row locked `for update`); a used, expired, revoked or other app's invite is refused, and the login shows a page that the invite does not work, with no session. Audited as `platform.client.guest.join`, without the guest's name.
- **A guest is bound by a keyed hash, never the national identity number.** The key is `HMAC(platform login key, tenant, client, pid)`, or the issuer and `sub` for a Microsoft login, so the same person has unrelated keys in two apps. genki keeps that key, the issuer, the display name from the login and the assurance level (`app_guests`). An invited guest gets its row when it uses the invite; an `anyone-with-id` guest at its first login, audited the same way, so the owner sees and can end every guest.
- **A guest is the principal kind `guest`,** made by the token verifier (`packages/identity/src/verify.ts`) only for a platform login token in a hosted app session whose person has no rights in the owning organisation and is a bound guest, or, in `anyone-with-id`, logged in with a national identity number at substantial or high. Someone of the organisation stays an employee. It holds no right, no scope, no `authorizedFor` and no person id. `confinedTo` names the tenant, the service and the Client.
  - `guestPolicy` (`packages/identity/src/policy.ts`) lets it invoke only that one service, without asking Altinn, and refuses `read-audit`.
  - It reaches the API only through the app's own channels `openai`, `conversations`, `feedback` and `facets` (`admitConfined` in `apps/api/src/frontends.ts`), never MCP, REST tools, tenant routes, keys or the console; each answers as for an unknown caller. A portal or console session never makes a guest.
  - The verifier asks the guest store on every call, so a removed guest or one past its end date is refused at the next call, with a live session, in both guest modes. Only a new invite lets a removed guest in again.
- **A person with no party in Altinn logs in through Ansattporten.** The platform login asks for the Altinn resource without `representation_is_required`, so Ansattporten lets a person with no organisation through with empty `authorized_parties`. For an app in a guest mode the BFF adds `substantial` to `acr_values` (`guestAcrValues`), so BankID and MinID are offered also where genki otherwise sends people straight to Entra ID.
- **The owner pays, with a limit per guest.** The model quota (`guestQuota` in `apps/api/src/app-guests.ts`) counts a guest's questions per day atomically (`app_guest_usage`) and refuses one past `questionsPerDay`, or once the day's priced usage reaches `krPerDay`, as an exhausted quota. Cost comes from the run's `kernel.usage` events priced like the usage page. A guest of an app that left the guest modes is refused.
- **The owner sees and ends guests.** `GET /tenants/{tenant}/clients/{id}/guests` lists the mode, the limit, the guests and the unused invites; `PUT` and `DELETE /tenants/{tenant}/clients/{id}/guests/{guest}` set an end date or remove a guest; `DELETE .../invites/{invite}` revokes an invite. All need manage-services and a change reason, and are audited as `platform.client.login`, `.invite`, `.invite.revoke`, `.guest.update` and `.guest.remove`.
- **Guest data is deleted when the guest ends.** Removing a guest deletes its name, assurance, usage, conversations (with their files, chunks and thread traces, as when a person deletes one) and projects, and keeps only its key marked removed (`removed_at`), so `anyone-with-id` does not let it in again. The guest is cut off first; `erased_at` records that the rest is gone, and the hourly sweep finishes an erasure that failed. Used invites stay with their reason, so a reason should not name the guest. An hourly sweep in the API does the same for guests past their end date and deletes invites that expired unused. Runs and feedback stay under the service's retention, like anyone else's.
- **Guests are marked.** The run log's actor is `kind: guest` with the guest's display name while the guest is kept. The hosted assistant shows a guest one line: «Du er gjest. Tjenesten tilhører {organisation}.».
- **`audience: public` stays refused** (`packages/definitions/src/validate.ts`). Who logs in is decided on the Client, not the service, and the definition check cannot see a Client's mode when a service is published.

## Amends

- ADR 0033: lockdown admits no guest to a model run, since a guest is neither a configured key nor an admitted login; guests need lockdown off, as genki runs today. A guest is never a member of the platform tenant.
- ADR 0036: a guest holds none of the five rights and is refused every tenant route. A member with only `use-services` no longer reads service definitions, dataset contents or the run log (`docs/api/changes/2026-12-04-use-services-reads-no-definitions-datasets-or-run-logs.md`).
- ADR 0061: the platform login lets guests in to a hosted app in a guest mode; the login host forwards an invite; `GET /bff/auth/me` answers `guest: { owner? }` for a guest.

## Why

A login mode on the Client keeps the service generic: the same service may run in an internal app and in a guest app. Binding guests by a keyed hash per app lets genki recognise a returning guest without holding a national identity number, and keeps two apps from matching their guests. A guest principal with no rights, confined to one service and one Client, reuses the confinement hosted apps already have instead of a second access model.

We turned down guest accounts in Altinn (the owner would need to delegate to people who are not in any organisation), and an open mode with an IP limit (behind the platform's front door the client address can be forged, and an open conversation would need storage with no owner).

## Consequences

- An app in `anyone-with-id` costs the owner up to `krPerDay` per person who logs in each day; there is no total limit per app beyond the organisation's model quota.
- The guest key depends on the platform login key: rotating it unbinds every guest, and lets a removed guest of an `anyone-with-id` app in again.
- Tests: `packages/identity/src/guest-login.test.ts`, `packages/identity/src/clients.test.ts` ("refuses login mode open with the reason it is not offered" and the rest under hosted clients), `apps/api/src/app-guests.test.ts`, `apps/api/src/bff/guest-login.test.ts` ("lets a person with no organisation in Altinn in through an invite, as a guest of that app", "refuses a removed guest on the next call, even with a live session") and `packages/providers-postgres/src/app-guests.test.ts` ("lets only one of two logins at the same time use an invite").
- Not built: a run against production Ansattporten with a person who has no party, which is the manual check before an app is switched to a guest mode.
