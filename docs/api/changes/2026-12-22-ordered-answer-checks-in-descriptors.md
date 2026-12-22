### 2026-12-22: a descriptor can hold answers to the order of the questions

- The `same-names` check in an operation descriptor takes an optional `ordered: true`: the answers must then come one for one in the order asked, and an answer with a `null` name counts at its position. Without it, order is still ignored.
- `operation@1` now also tries each `same-names` check on its own against the recorded answers, with an item missing, extra and, when ordered, moved. An upload whose check lets one through answers `422`. A check is tried only where its `actual` reads a list that is not empty in the recorded answer.
- A descriptor call that fails a check now counts the usage the provider billed, named units such as `page` included. A live session that fails a check in a setup step still counts nothing.
- An uploaded descriptor can now hold `ordered`, an optional field. A release without it refuses such a descriptor.
