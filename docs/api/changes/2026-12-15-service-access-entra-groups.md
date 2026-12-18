### 2026-12-15: a service's access limit may name Entra ID groups

- `PUT /tenants/{tenant}/access/services/{service}` takes `entraGroups`, at most 20 Entra ID group object ids, beside or instead of `members`. A `selected` limit needs at least one person or one group. An Entra ID login in one of the groups may use the service, if genki already lets that login in (ADR 0060).
- Left out, `entraGroups` keeps the groups already on the limit; `[]` removes them. A group that is not a GUID is refused with `400` on `entraGroups`, and the answer does not repeat it.
- `GET /tenants/{tenant}/access/services` and the `PUT` answer list `entraGroups` on each service, empty when the limit names people only.
