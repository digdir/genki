### 2026-12-02: whether Claude is connected in Utforming

- New, behind `blockStudio`: `GET /tenants/{tenant}/design-connector/status` (`manage-services`), the caller's own status in that organisation: `authorized` while a grant they approved there is live, `authorizedUntil` when it ends, and `lastUsedAt`. `DELETE /tenants/{tenant}/design-connector/grants` ends it at once.
- `GET /tenants/{tenant}/design-connector/request` adds `readAt`, when Claude first read the request.
