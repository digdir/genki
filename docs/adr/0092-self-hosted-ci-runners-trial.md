# 0092 Self-hosted CI runners in Azure for trusted runs, as a trial

Status: proposed, 2026-12-09 (a one-month trial from the deploy until about 2027-01-09, then a decision; built, not deployed; off until `CI_AZURE_RUNNERS` is `on`)

Left: the test shards and the image builds, which need Docker; workflows other than `ci.yml`; a runner for any other repository.

## Context

genki's CI waits 20 to 30 minutes for GitHub-hosted machines: the digdir organisation shares about 20 concurrent jobs across all its repositories. A sample of 60 `ci.yml` runs from 6 to 9 December 2026 queued a job 1.5 to 5 minutes on average before it started, and the test shards waited longest (317 s on average). Self-hosted runners would take genki's jobs off that shared pool.

digdir/genki is public. On a self-hosted runner, a job runs whatever code its workflow file and its checkout hold, and on a pull request both come from the pull request. Anyone may open one from a fork. So outsiders must never get code onto our runners.

## Decision

- **Ephemeral runners in Azure Container Apps.** `infra/ci-runners.bicep` deploys, in a resource group of its own (`rg-genki-ci-runners-noe`, Norway East) with its own virtual network: a Consumption environment, and one Container Apps job per runner size that the KEDA `github-runner` scaler starts from GitHub's queue, from zero, one job per container: small (1 vCPU, 2 GiB, label `genki-small`) and large (4 vCPU, 8 GiB, label `genki-large`), at most `smallMaxExecutions` and `largeMaxExecutions` at once. Each container registers one runner with `--ephemeral`, runs one job and stops.
- **Its own identity, with two roles.** `genki-ci-runner-id` has AcrPull on the runner registry and Key Vault Secrets User on the one credential secret in the runner vault, scoped to that secret, and no role on genki's resource groups, databases, other secrets or storage. Container Apps uses it only to pull the image and read the secret (`identitySettings` `lifecycle: None`): the job's code gets no token. A separate `genki-ci-push-id` has AcrPush on the runner registry only, for the image workflow, through a federated credential for the GitHub environment `ci-runners`.
- **The GitHub credential.** A GitHub App is preferred: with organisation runners it needs only Self-hosted runners (read and write) on the organisation and Actions (read) on genki; its private key is the vault secret. A fine-grained personal access token works too (`credentialKind: pat`), but it belongs to a person and needs Administration (read and write) on the repository for repository runners. The container reads the credential, gets a registration token, and drops it from its environment before it starts the runner as an unprivileged user without sudo, so a job cannot read it.
- **The runner image.** `docker/ci-runner/Dockerfile`: GitHub's runner image pinned by digest, Node from `mise.toml` through mise, Chromium for Playwright at the lockfile's version, and actionlint, gitleaks and the GitHub CLI pinned by sha256, so no job downloads them. `.github/workflows/ci-runner-image.yml` builds it only on `main` (on a push that touches its files, weekly, or by hand) and attests its provenance as `images.yml` does. No Docker daemon: Container Apps does not run privileged containers.
- **The job-started hook.** `ACTIONS_RUNNER_HOOK_JOB_STARTED` runs `scripts/ci-runner-hook.ts` before every job; when it refuses, `docker/ci-runner/job-started.sh` also kills every process of the runner user, so the runner and its container stop and no later step of the job runs, not even one with `if: always()`, which the runner otherwise still runs after a failed hook. It reads `GITHUB_EVENT_PATH` and `GITHUB_EVENT_NAME` and fails the job with a clear message unless the repository is digdir/genki (in the environment and in the payload) and the run is a merge queue run for `main`, a push to `main`, a pull request whose head repository is digdir/genki and whose sender is a maintainer, or a `workflow_dispatch` or `schedule` run whose actor is a maintainer. The maintainer list is everyone with write, maintain or admin access to digdir/genki, written into the image at build time by `scripts/ci-runner-maintainers.ts` from `gh api repos/digdir/genki/collaborators?permission=push`; the build fails when the list is empty. A pull request cannot change the list for its own run, since the image is built from `main` only.
- **Routing.** Each routed job in `ci.yml` has `runs-on: ${{ (<trusted>) && 'genki-small' || 'ubuntu-latest' }}` (or `genki-large`), where `<trusted>` is the same condition as the hook, with one difference: a workflow cannot read the maintainer list, so it asks for a same-repository pull request whose sender is a user, not a bot. A bot's pull request runs on GitHub-hosted runners; a user with write access who is not yet in the list gets a refused job until the weekly rebuild or a manual run of the image workflow. Small: `scope`, `reviewed`, `check`, `secrets`. Large: `static`, `typecheck`, `size`, `docling`. On our runners, `actions/cache` and mise's cache are skipped, and actionlint and gitleaks run from the image instead of `docker run`.
- **Warm caches.** A Premium NFS share in the runner resource group is mounted at `/cache`, reached only from the runner subnet, with shared keys off. It holds npm's cache (`npm_config_cache=/cache/npm`): the package tarballs in it are checked against the lockfile's integrity hashes by `npm ci`, but `npx` reuses packages in its `_npx` folder unchecked, so no routed job may use `npx` for a package outside the lockfile. Binaries a job runs (Node, Playwright's Chromium, the CLI tools) are in the image, not the share. A scheduled Container Apps job, `genki-ci-cache-purge`, empties the share every Sunday at 03:00 UTC.
- **The kill switch.** The repository variable `CI_AZURE_RUNNERS`: anything but `on` sends every job to `ubuntu-latest`. It is off until the deploy is done, since a job whose `runs-on` label no runner serves waits in the queue.
- **The trial and the rollback.** The trial runs for a month from the deploy, until about 2027-01-09. A budget on the runner resource group alerts genki's action group at 3,500 kr and 5,000 kr a month. `scripts/ci-timing.ts` compares queue wait (created to started), job time and run time per workflow and runner kind for two date ranges from the GitHub API. The rollback is two steps: set `CI_AZURE_RUNNERS` to anything but `on`, then delete the resource group `rg-genki-ci-runners-noe`.

## The five layers

1. **Outside contributors wait for approval.** The repository setting «Require approval for all external contributors» keeps a fork's workflow from running until a maintainer approves it. It does not cover members of the digdir organisation: a member without write access to genki gets a fork's workflow run without approval, and only layer 2 stops it.
2. **The job-started hook** refuses any untrusted job on the runner itself, from the image and not from the pull request, so a fork that edits `runs-on` to our labels still gets nothing run.
3. **Routing** sends untrusted runs to GitHub-hosted runners, so they never wait for or reach ours. It is a convenience, not a boundary: a pull request can edit `ci.yml`.
4. **The runner group** (`genki`, used by `RUNNER_SCOPE=org`) is limited to digdir/genki, so another digdir repository's jobs never reach our runners. With `RUNNER_SCOPE=repo` the runners are registered on digdir/genki alone. A group limited to `ci.yml` on `main` would refuse pull request and merge queue runs, whose workflow ref is not `main`, so it is limited to the repository only.
5. **Ephemeral and isolated.** One job per container, then the container is gone; its own network, environment, registry, vault and identity, and nothing of genki's within reach.

## Threat model

- **A fork pull request** is refused by layers 1, 2 and 3 (layer 1 only for people outside the digdir organisation); the hook and the routing are tested. That a refused job runs no `if: always()` step is not proven until a refused pull request is tried on a deployed runner: do that before `CI_AZURE_RUNNERS` is turned on.
- **A fork pull request in the merge queue** runs on our runners, as any merge queue run does: adding a pull request to the queue means trusting its code.
- **A maintainer's pull request with a malicious dependency** runs on our runner as it would on GitHub's. It gets no Azure token, no genki secret and no Docker, and its container is gone after the job; it can write to the npm cache, which the next `npm ci` checks against the lockfile, and the share is emptied weekly.
- **A leaked GitHub credential** could register runners that take genki's jobs. The App's key lives only in the runner vault and in the container's environment until the runner starts; an App key is rotated in the App's settings.
- **A stale maintainer list** refuses a new maintainer's runs (a failed check, not a breach) and keeps a removed maintainer for at most a week, who no longer has write access to push a branch anyway.

## What stays on GitHub-hosted runners

The test shards: 63 test files start Postgres with Testcontainers, which needs Docker. The `image` job and `images.yml`. CodeQL. Every other workflow. In the sample the test shards were 72 % of `ci.yml`'s job-minutes, outside the image build, so this trial moves the other jobs (about 60 % of `ci.yml`'s jobs) off the shared pool, which shortens the shards' wait for a GitHub slot, but does not run the shards on our runners.

## Cost

Azure Container Apps Consumption list prices (https://azure.microsoft.com/pricing/details/container-apps/, and the Azure retail prices API on 2026-12-09): Norway East 0.000024 USD per vCPU-second and 0.000003 USD per GiB-second; West Europe 0.000034 and 0.000004. A large runner costs 0.0072 USD a minute in Norway East (0.0101 in West Europe), a small one 0.0018 (0.0025). Each job adds 45 s for the container to start and register. The free monthly grant is left out, since genki's own apps already use it.

The load: about 94,000 job-minutes and 44,000 jobs a month could move by the measured load of 6 to 9 December (everything but CodeQL and image builds). Of `ci.yml`, about 19,400 job-minutes and 17,200 jobs a month can move today: the sample of 60 runs scaled to `ci.yml`'s 75 % share, without the test shards and the image build. Light jobs are `scope`, `reviewed`, `check` and `secrets`.

| Option                            | Region      | All 94,000 job-min (if nothing needed Docker) | What moves today (`ci.yml` without tests) |
| --------------------------------- | ----------- | --------------------------------------------: | ----------------------------------------: |
| Everything on large               | Norway East |                                       914 USD |                                   232 USD |
| Light on small, heavy on large    | Norway East |                                       832 USD |                                   176 USD |
| Heavy only, light stays on GitHub | Norway East |                                       804 USD |                                   157 USD |
| Everything on large               | West Europe |                                     1,280 USD |                                   325 USD |
| Light on small, heavy on large    | West Europe |                                     1,165 USD |                                   246 USD |
| Heavy only, light stays on GitHub | West Europe |                                     1,126 USD |                                   219 USD |

Fixed costs a month on top: the Premium NFS cache share (100 GiB minimum) 22.88 USD in Norway East (19.20 in West Europe), the Basic registry 5.00 USD, and logs a few USD.

Recommended: light jobs on small and heavy jobs on large, in Norway East: about 176 USD plus about 33 USD fixed, about 210 USD or about 2,200 kr a month (at 10.5 kr per USD), under the budget's first alert. Heavy only saves about 20 USD but leaves about 8,000 light jobs a month in the shared pool, and the queue, not the compute, is what we pay to remove.

## Why

Container Apps jobs scale from zero on GitHub's queue with no machines to keep, and an ephemeral container per job gives the isolation a public repository needs without a cluster to run. Actions Runner Controller on AKS runs Docker in privileged pods and needs a cluster kept up; virtual machine scale sets give Docker but bill whole machines and need images of their own. GitHub's larger runners need a paid plan. The hook is the boundary because it is the one layer a pull request cannot edit; the other layers keep untrusted runs from reaching it and limit what a trusted one could do.

## Consequences

- A refused job must be tried once on a deployed runner before `CI_AZURE_RUNNERS` is turned on (checklist step 8): a pull request from a fork that targets `genki-small` with an `if: always()` step that prints a marker, which must not appear.
- An admin does the steps in [infra/README.md](../../infra/README.md#ci-runners) before `CI_AZURE_RUNNERS` is turned on: the approval setting, the GitHub App and its key in the vault, the runner group, the `ci-runners` environment limited to `main`, and the two deploys.
- The test shards stay on GitHub until they need no Docker, or until a runner with Docker (a virtual machine per job) is decided on after the trial.
- The runner identity's roles, the Key Vault reference, the cache share's network rules and the budget's thresholds are checked by `scripts/ci-runners-infra.test.ts`, which runs only where the Azure CLI is installed, as genki's other Bicep tests do.
- A runner image older than GitHub's supported runner versions stops taking jobs: the pinned base image is updated by Renovate like the other pins.

## Verified by

- A fork pull request is refused: `scripts/ci-runner-hook.test.ts` "refuses a pull request from a fork, even when a maintainer sent it"
- A non-maintainer's pull request is refused: `scripts/ci-runner-hook.test.ts` "refuses a same-repository pull request whose sender is not a maintainer"
- Another repository is refused: `scripts/ci-runner-hook.test.ts` "refuses any job from another repository than digdir/genki"
- Dispatch and schedule need a maintainer: `scripts/ci-runner-hook.test.ts` "refuses workflow_dispatch and schedule by someone who is not a maintainer"
- A merge queue run for main runs: `scripts/ci-runner-hook.test.ts` "allows a merge queue run for main and refuses one for another branch"
- A push to main runs: `scripts/ci-runner-hook.test.ts` "allows a push to main and refuses a push to any other branch"
- A maintainer's same-repository pull request runs: `scripts/ci-runner-hook.test.ts` "allows a maintainer’s pull request from a branch in digdir/genki"
- A refusal stops the runner: `scripts/ci-runner-hook.test.ts` "kills every process of the runner user, so no later always() step of the job runs"
- An empty maintainer list fails the build: `scripts/ci-runner-hook.test.ts` "fails the image build when no one has write, maintain or admin access"
- A fork pull request goes to GitHub: `scripts/ci-runner-routing.test.ts` "sends a pull request from a fork to ubuntu-latest"
- The kill switch: `scripts/ci-runner-routing.test.ts` "sends everything to ubuntu-latest while the kill switch CI_AZURE_RUNNERS is not on"
