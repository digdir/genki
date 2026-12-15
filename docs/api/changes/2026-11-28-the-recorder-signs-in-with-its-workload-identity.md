### 2026-11-28: the recorder signs in with its workload identity

- `POST /recorder/demos/{id}/recordings`, `PUT /recorder/recordings/{id}/files/{name}`, `POST /recorder/recordings/{id}/finish` and the recorder's reads take, besides `x-recorder-key`, an Entra token in `authorization` whose `oid` is the recorder job's identity (`GENAI_DEMO_RECORDER_PRINCIPAL_ID`). Any other bearer gets `401` `urn:genai:problem:recorder-key`, also in lockdown, where it got `403` before. These writes take no change reason.
