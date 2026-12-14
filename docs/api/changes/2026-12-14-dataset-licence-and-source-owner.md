### 2026-12-14: a dataset's licence and source owner

- A dataset takes `licence` (`status` `licensed`, `terms` or `unknown`, with `url`, `note` and an optional `credit`) and `sourceOwner` (`name` and an optional `orgNumber`), on the dataset routes and in the entry on the catalog routes. `null` clears either; a `PUT` on the dataset routes that leaves them out keeps them, while a catalog route entry without them clears them.
- `GET` of a dataset gives them, with `licence.label` when the status is `licensed` and genki knows the licence address.
- A wrong shape, or an organisation number that fails the mod 11 check, is refused with `400`.
- Fields are only added. The release before this one keeps them through every save, so this release is safe to deploy after it.
