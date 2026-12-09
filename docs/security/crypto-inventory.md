# Crypto inventory

Every place genki uses cryptography, what it uses, who can change it, and the post-quantum option, as on 9 December 2026. The weekly [post-quantum check](../../.github/workflows/pqc-check.yml) (`scripts/pqc-check.ts`, hosts and issuers in `scripts/pqc-check.json`) measures the TLS and token rows against the real endpoints and writes the result to its job summary; when it shows a change, update this page.

Quantum safe means a hybrid ML-KEM key exchange or an ML-DSA signature. Symmetric ciphers and hashes at 256 bits stay safe.

## Ours, already safe

| Use                                | Algorithm                                                                                                                           | Owner             | Post-quantum option | Risk |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------- | ---- |
| Content and tenant secrets at rest | AES-256-GCM, a key per organisation and scope from versioned master keys ([ADR 0070](../adr/0070-versioned-content-master-keys.md)) | genki maintainers | Already safe        | Low  |
| BFF sessions                       | AES-256-GCM (`apps/api/src/bff/sessions.ts`)                                                                                        | genki maintainers | Already safe        | Low  |
| Webhook signatures and pseudonyms  | HMAC-SHA256 (`packages/composition/src/webhook-signature.ts`, `apps/api/src/sink-labels.ts`)                                        | genki maintainers | Already safe        | Low  |
| API keys and grants                | Stored as SHA-256 digests (`packages/identity/src/api-keys.ts`)                                                                     | genki maintainers | Already safe        | Low  |
| Azure Storage and Postgres at rest | AES-256, Microsoft managed keys                                                                                                     | Microsoft         | Already safe        | Low  |

## In transit, hybrid already

| Use                                                             | Algorithm                            | Owner                  | Post-quantum option                                            | Risk |
| --------------------------------------------------------------- | ------------------------------------ | ---------------------- | -------------------------------------------------------------- | ---- |
| API to Altinn (`platform.altinn.no`, `platform.tt02.altinn.no`) | X25519MLKEM768, RSA 2048 certificate | Digdir Altinn          | Key exchange done; certificates wait for ML-DSA in the web PKI | Low  |
| API to the AI gateway (`api.aivar.no`)                          | X25519MLKEM768, RSA 2048 certificate | The gateway's operator | As above                                                       | Low  |
| CI to Sigstore (Fulcio, Rekor)                                  | X25519MLKEM768, RSA 2048 certificate | Sigstore               | As above                                                       | Low  |

## Classical

| Use                                                                                     | Algorithm                                                                                                   | Owner                                                                     | Post-quantum option                                    | Risk                                                         |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------ |
| Browser to Container Apps ingress (portal, api, console, assistant, `*.apps`)           | X25519, RSA 2048 certificate                                                                                | Microsoft (Container Apps ingress)                                        | None we can set; follows when Azure turns on ML-KEM    | Medium: traffic recorded today can be read later             |
| API to Azure OpenAI and Foundry, Entra ID logins                                        | P-384 (secp384r1), RSA 2048 certificate                                                                     | Microsoft                                                                 | None we can set                                        | Medium: prompts and answers cross it                         |
| Logins with ID-porten, Ansattporten, Maskinporten                                       | X25519, RSA 2048 certificate                                                                                | Digdir ID-porten                                                          | Ask for X25519MLKEM768 on their edge                   | Medium                                                       |
| Tokens from every issuer (Entra, ID-porten, Ansattporten, Maskinporten, GitHub Actions) | RS256, RSA 2048 and 3072 keys                                                                               | The issuers                                                               | ML-DSA in JOSE, once issuers publish it                | Low now: forging needs a quantum computer at the time of use |
| Maskinporten client assertions (Altinn lookups)                                         | RS256                                                                                                       | genki maintainers, within what Maskinporten accepts (RS256, RS384, RS512) | Follows Maskinporten                                   | Low now                                                      |
| TLS certificates on our hosts                                                           | RSA 2048                                                                                                    | Microsoft managed certificates                                            | ML-DSA certificates when CAs and browsers support them | Low now                                                      |
| Image attestations                                                                      | ECDSA (Sigstore)                                                                                            | genki maintainers, Sigstore                                               | ML-DSA when Sigstore offers it                         | Low now                                                      |
| API and jobs to Postgres                                                                | TLS 1.3 only in the template (`ssl_min_protocol_version`); key exchange not measured, the server is private | genki maintainers, Microsoft                                              | Follows Azure's server OpenSSL                         | Low: private network                                         |
