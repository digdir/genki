# @genai/crypto-policy

Every algorithm genki chooses, named once, by purpose. Callers ask for a purpose and never name an algorithm, so a swap is a change here and nowhere else.

- `@genai/crypto-policy`: the suites as plain data, and `webDigest` for the browser and other code without `node:crypto`.
- `@genai/crypto-policy/node`: `hasher`, `hmacFor`, `deriveKey`, `sameSecret`, `aeadSeal` and `aeadOpen`.

## What it names

| Purpose                                        | Today                                   | Used by                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Content format `0x01`                          | AES-256-GCM, 12-byte nonce, 16-byte tag | Untagged and version 1 sealed values and wrapped keys ([ADR 0070](../../docs/adr/0070-versioned-content-master-keys.md))                   |
| Content format `0x02`                          | The same, bound to tenant and scope     | Wrapped content keys from master key version 2                                                                                             |
| `sessionSeal`                                  | AES-256-GCM, 12-byte nonce, 16-byte tag | The dev-only in-memory BFF sessions                                                                                                        |
| `hashes.content`                               | SHA-256                                 | Content addresses, ETags, cache keys and ids; not secret                                                                                   |
| `hashes.secretDigest`                          | SHA-256                                 | Stored digests of API keys, grants, invite codes, session ids and tokens                                                                   |
| `hashes.comparison`                            | SHA-256                                 | `sameSecret`, a constant-time compare of two values of any length                                                                          |
| `hmacs.webhookSignature`                       | HMAC-SHA256                             | The `genai-signature` webhook header                                                                                                       |
| `hmacs.pseudonym`, `proxyPerson`, `personKey`  | HMAC-SHA256                             | Pseudonyms in traces and labels, the BFF's person id, the access person key                                                                |
| `hmacs.platformLoginSubject`, `guestPersonKey` | HMAC-SHA256                             | Set aside for the subjects and guest keys in `packages/identity/src/verify.ts`                                                             |
| `kdfs.platformLoginSubject`                    | HKDF-SHA256                             | The platform login subject key derived from the content master key                                                                         |
| `tokenAlgorithms`                              | Empty slot                              | The JWS algorithm names live here (`jwsAlgorithms`, `defaultVerifyAlgorithms`, `ownSigningAlgorithm`); `packages/identity` re-exports them |

## Rules

- A new purpose is a new key here, even when it uses the same algorithm as another one.
- A stored value made with a purpose, such as an API key digest or a format byte, keeps its meaning. A swap for stored data adds a new format or a new version and reads both, in two releases: readers first, then writers.
- `npm run crypto:lint` (`scripts/crypto-lint.ts`) fails on an algorithm name written as a string literal in `apps/*/src` or `packages/*/src` outside this package, where it picks an algorithm: an argument to a known crypto function (also under an aliased import), the value of an algorithm-named key such as `alg`, `algorithms` or `hash`, a constant, or a crypto call inside code carried as a string. It guards against drift in algorithm names, not against a deliberate workaround: it does not follow an algorithm through variables, other modules, element access or template strings with substitutions, and does not read test files or `scripts/`. `scripts/crypto-lint.json` lists the exceptions, each with a reason and a count: protocol-fixed uses (PKCE, the WebSocket handshake, the WebAssembly host functions), Clojure-compatible value hashes, the kernel, the token code until it moves here, and the knowledge pipeline.
- Once a year, the swap drill (`packages/providers-postgres/src/crypto-swap-drill.test.ts`) adds a hypothetical format with `withContentFormat` and proves that sealing and wrapping under it needs no caller change.
