### 2026-12-22: a descriptor can hold answers to the order of the questions

- The `same-names` check in an operation descriptor takes an optional `ordered: true`: the answers must then come one for one in the order asked, and an answer with a `null` name counts at its position. Without it, order is still ignored.
- `operation@1` now also sends each recorded answer a `same-names` check reads again with an item missing, extra and, when ordered, moved. An upload whose check lets one through answers `422`.
- A descriptor call that fails a check now counts the usage the provider billed.
- An optional field is added. No stored shape changes.
