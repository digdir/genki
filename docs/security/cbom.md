# Cryptography bill of materials

Generated from [cbom-baseline.json](cbom-baseline.json) by `node scripts/cbom.ts --accept`; do not edit by hand. CI builds the same CycloneDX CBOM from the source on every pull request and fails when it finds an algorithm, a parameter set, or a new use site of a public-key algorithm that the baseline does not have. Each image built on main carries its CBOM as a signed attestation. An unresolved algorithm is chosen at run time, from a key or a setting; its use sites are gated like those of a public-key algorithm.

| Algorithm                | Where                                                                | Purpose                                                       | Quantum                |
| ------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------- |
| AES-256-GCM              | `packages/crypto-policy`, `scripts`                                  | encryption                                                    | quantum-safe           |
| Ed25519                  | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| EdDSA                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| ES256                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| ES384                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| ES512                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| HKDF-SHA256              | `packages/crypto-policy`, `scripts`                                  | key derivation                                                | quantum-safe           |
| HMAC-SHA256              | `packages/crypto-policy`, `packages/identity`, `packages/operations` | message authentication                                        | quantum-safe           |
| MD5                      | `packages/valuehash`                                                 | hashing                                                       | weak, not for security |
| ML-DSA-44                | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | quantum-safe           |
| ML-DSA-65                | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | quantum-safe           |
| ML-DSA-87                | `apps/api`, `packages/identity`, `scripts`                           | key generation, key import, token signing, token verification | quantum-safe           |
| ML-KEM-1024              | `scripts`                                                            | key generation                                                | quantum-safe           |
| PS256                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| PS384                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| PS512                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| RS256                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| RS384                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| RS512                    | `apps/api`, `packages/identity`                                      | key generation, key import, token signing, token verification | classical              |
| RSA                      | `scripts`                                                            | key generation                                                | classical              |
| SHA-1                    | `packages/operations`, `packages/valuehash`                          | hashing                                                       | weak, not for security |
| SHA-256                  | `apps/admin-mcp`, `apps/api`, `apps/assistant` and 12 more           | hashing                                                       | quantum-safe           |
| unresolved (jose)        | `packages/identity`                                                  | key import, token verification                                | unknown                |
| unresolved (node:crypto) | `scripts`                                                            | signing                                                       | unknown                |
| X25519                   | `scripts`                                                            | key generation                                                | classical              |
