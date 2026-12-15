### 2026-12-02: longer demo briefs

- `POST /operator/demo-drafts` takes a `description` of up to 12,000 characters, and `POST /operator/demos/{id}/director` a `message` of up to 12,000 (2,000 before for both). A longer one is still `400` naming the field. With `minutes`, the writer is asked for about 8 steps a minute; without it, for one step per scene the brief numbers. At most 50 either way.
