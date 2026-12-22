### 2026-12-22: a failed run inside the API keeps only a safe error

- When an error thrown while a run inside the API works makes it fail, the run's `error`, and a connector's `lastSync.error` with it, is now what a run as knowledge jobs gives for a failed listing: the general message that listing the source failed after its retries, or a source refusal's own message after its lead-in, at most 500 characters of it. Before, it was the error's full message, which could name a connection, a host or a user.
- A run that reached `maxDocumentFailures` still says how many documents failed, and the texts for a run cut short by a restart and for a scheduled run that was refused are unchanged.
- Only the text changes. Runs that ended before keep the error they stored. No stored shape changes, so the release before this one runs beside it during a deploy.
