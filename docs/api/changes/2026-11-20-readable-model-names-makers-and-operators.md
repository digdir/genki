### 2026-11-20: readable model names, makers and operators

- `GET /models` answers a readable `name` (`GPT-6 Luna` for `gpt-6-luna`, `Borealis 27B` for `sigma2:borealis-27b`), still with the deployment or id added where two names collide, and the same names reach the playground, the step operations and the builder assistant.
- `maker` is read from the model name when the model list sets none, and `operator` is the host a gateway deployment names before its colon (`aivar:`, `sigma2:`), else the connection's operator, else one read from the connection address (Azure AI Foundry). New `gateway: true` when the connection is marked as the AI gateway.
- In `GET /tenants/{tenant}/building-blocks` a model block's `name` is the readable name, decided among the models the tenant sees, and the model block's `maker` is read the same way.
