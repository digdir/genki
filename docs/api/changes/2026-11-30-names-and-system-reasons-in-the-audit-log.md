### 2026-11-30: names and system reasons in the audit log

- No route gives an operator's name to anyone but an operator: `publishedByName`, `updatedByName`, `byName`, `actorName`, `operatorName` and the other `*Name` fields beside an operator's id are left out for everyone else (ADR 0010). `GET /tenants/{tenant}/audit` gives `actorName` for an operator's entries when an operator reads it. A name is never an email.
- `GET /tenants/{tenant}/audit`, `GET /operator/audit` and `latestAudit` in `GET /operator/tenants/{tenant}` give a reason that matches one the platform or the portal writes itself in the reader's language, with the new `systemReason: true`.
- Audit entries carry the new optional `via` (`design-connector` when the person acted through Claude in Utforming), and `GET /tenants/{tenant}/audit` the new optional `targetName`, such as a demo's title for `demo-recording:{id}`.
- An `actor-name` header that is an email is ignored.
