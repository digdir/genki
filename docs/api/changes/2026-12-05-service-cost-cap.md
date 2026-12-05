### 2026-12-05: a cost cap per service

- `GET /tenants/{tenant}/services/{id}/cost-cap` (`use-services`) gives `krPerMonth` (the cap, or `null`), `since` (the start of the calendar month in UTC) and, for a member with `view-usage`, `spentKr` (what the service's runs have cost since then).
- `PUT /tenants/{tenant}/services/{id}/cost-cap` with `{ krPerMonth }` sets the cap, or removes it with `null`. It needs `manage-services` and a `change-reason`, and is audited as `platform.service.cost-cap`. 400 when the cap is not a number above 0 and at most 1,000,000.
- Once a capped service's spend this month reaches the cap, a new run answers 429 `urn:genai:problem:service-cost-cap-reached` with Retry-After to the next month, and the refusal is audited as `platform.service.cost-cap.refused`. A run already going is not stopped. A batch run stops with `errorCode` `service_cost_cap_reached`, which is also the code of the item the cap refused. Quality runs, drafts and the playground are not capped.
- A publish refused because the service's environments kept moving while it was checked answers like a stale publish (`definition-stale`); try again.
