### 2026-12-14: a dataset keeps a stored field this version does not know

- A dataset entry stored with a field this version does not know now loads and keeps the field through every save. Before, the entry was skipped (`catalog entry skipped`, `/health` degraded), and a save through `PUT /operator/datasets/{id}` or `PUT /tenants/{tenant}/datasets/{id}` dropped the field.
- A catalog save that adds a dataset field this version does not know is still refused with `400`; its error path is now `spec.<field>`, where it was `datasets.<n>`. A catalog save that changes the value of such a stored field is refused the same way, and one that leaves it out keeps it.
- No field is added or removed. This lets the next release add dataset fields, such as a licence, without an older replica losing them during the deploy.
