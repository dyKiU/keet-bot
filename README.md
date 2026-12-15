# Keet message bridge

The bridge connects a Keet room to a messaging agent through a local Unix socket. The connector launches a separately acquired Keet worker and maps its room, history, send, and subscription APIs onto the generic bridge interface. It uses a dedicated store and an explicitly allowed room.

- `source/bridge-framework` contains the bot, provider clients, socket protocol, and synthetic demo.
- `source/keet-connector` contains the current-engine worker launcher, RPC compatibility profiles, normalized message connector, and disposable smoke test.
- `compat/linux-x64.json` records the qualified Linux AppImage release. The app version describes the Keet package, while the core version and ABI come from its worker.

The framework is the existing V2 message bridge used by the Keet connector. The first source snapshot uses fresh Git history. Runtime configuration, credentials, identities, stores, logs, and environment-specific integrations belong outside this repository.

The two packages carry the contributors' ISC license. Keet and its runtime are third-party software and are acquired independently from their publisher.

## Local development

Requires Node 22 or newer. Run these commands from the repository root on Linux or macOS.

```sh
npm --prefix source/bridge-framework ci
npm --prefix source/keet-connector ci
npm --prefix source/bridge-framework test
npm --prefix source/keet-connector test
npm --prefix source/bridge-framework run demo
```

For a real connection, use your own Keet identity and an existing room in a dedicated store. Supply paths and room selection at runtime. The socket parent directory must be owned by the user and mode 700. Startup verifies the worker's SHA-256 against the reviewed platform pin before spawning it. Linux x64 uses `compat/linux-x64.json` and Apple Silicon uses `compat/darwin-arm64.json`. Use a versioned runtime directory so a desktop app update can be qualified separately.

```sh
npm --prefix source/keet-connector run serve -- \
  --app-root /path/to/keet/resources/app --store /path/to/private/bridge-store \
  --socket /path/to/private/run/messages.sock --room ROOM_ID
```

See the framework package for bot and provider configuration.

## GitHub maintenance

The repository has three automated PR paths. All three use a separate merge App, `dykiu-keet-pin-merge[bot]`. It verifies the current PR head, approves that commit and requests a squash merge with the same SHA. Merges are queued across branches. The App has a **Pull requests only** bypass for the update rule on `main`. GitHub’s native auto-merge setting can stay off.

| Change | Who proposes it | What must pass |
| --- | --- | --- |
| npm dependencies | Dependabot | Bridge CI plus Linux, Apple Silicon and Windows qualification |
| GitHub Actions | Dependabot | Bridge CI and the qualification workflows affected by the update |
| Keet release pin | `dykiu-keet-pin-updates[bot]` | Bridge CI and an exact build match on the platform named by the pin |
| Bridge implementation or tests | Repository owner or account-verified Cursor repair | Bridge CI, all three platform checks and the provenance checks below |

### Dependabot and dependency alerts

[Dependabot](.github/dependabot.yml) checks both npm packages and GitHub Actions on Mondays at 07:00 UTC. It opens separate PRs and can rebase them when earlier updates conflict. Rebasing changes the head SHA and starts fresh checks.

[Auto-merge Dependabot](.github/workflows/auto-merge-dependabot.yml) accepts major, minor and patch updates. It requires a single verified Dependabot commit from this repository. An npm PR may modify only the matching package manifest or lockfile. An Actions PR may only replace full commit SHAs on existing `actions/*` references. The merge token requests Workflows write access only for Actions updates.

[Dependency audit](.github/workflows/dependency-audit.yml) runs separately on Mondays at 07:17 UTC. It audits both lockfiles and creates or updates the **Dependency vulnerability alert** issue for high or critical findings. Failed requests and malformed reports fail the job. Inspect the run summary to distinguish a registry problem from a reported vulnerability.

### Platform checks and Keet pins

[Bridge CI](.github/workflows/ci.yml) runs on Linux. It checks publication safety, npm audits, type checks, tests, the socket demo and release packaging. Changes under either source package also run the platform checks below against official Keet downloads in disposable stores.

| Platform | Daily discovery (UTC) | Package and pin | Live check |
| --- | --- | --- | --- |
| Linux x64 | 06:17 | AppImage · [Linux pin](compat/linux-x64.json) | RPC, boot, swarm, room operations and Unix socket round trip |
| macOS ARM64 | 06:47 | DMG · [Apple Silicon pin](compat/darwin-arm64.json) | Same checks plus both package suites on macOS |
| Windows x64 | 06:47 | MSIX · [Windows pin](compat/win32-x64.json) | RPC, boot, swarm, room operations, direct connector send/readback and portable tests |

Windows runs the worker and normalized connector in CI. The standalone socket service still requires POSIX ownership and permissions. The Windows suite excludes Unix socket, Unix permission, shell workflow and packaging tests. Linux and macOS cover those paths.

[Upstream compatibility](.github/workflows/upstream.yml) handles Linux. [Native compatibility](.github/workflows/native.yml) handles macOS and Windows. A new compatible build produces a separate PR for each platform. The opener App uses `keet/pin-<archive SHA-256>`. [Auto-merge pin PR](.github/workflows/auto-merge-pin.yml) allows a single modified platform pin, checks the branch digest, and keeps ABI and required method count fixed. On a pin PR the official download must match every proposed field. If upstream changes again, a successful smoke test of different bytes cannot qualify that PR.

### Bridge repairs and account verification

1. A Linux RPC mismatch opens a compatibility issue keyed by archive digest. Download, layout, startup and network failures block qualification and need investigation. Native failures appear in the corresponding Actions job.
2. To request a repair, run **Upstream compatibility** on `main` with **Launch a repair agent** selected. The workflow launches Cursor only for a reproduced Linux RPC incompatibility. Scheduled checks do not start paid agents. It records the launch on the issue to avoid duplicate requests.
3. The repair agent works on a branch from `main`. It reproduces the failure, adds a synthetic regression and changes the connector under [source/keet-connector](source/keet-connector). Shared messaging code lives in [source/bridge-framework](source/bridge-framework). Keep pin updates separate.
4. [Auto-merge bridge](.github/workflows/auto-merge-bridge.yml) requires an open, ready, same-repository PR to `main` from `dyKiU`. The owner must have triggered successful runs of all three workflows on that head. Only added or modified TypeScript and MJS files under the two packages’ `src/` and `test/` directories qualify.
5. The [bridge policy](scripts/bridge-policy.mjs) accepts owner commits or a `cursor/` branch with GitHub-verified `cursoragent` commits. For Cursor it also reads the agent ID from the PR link and checks the latest completed run through the configured account’s API. The repository, branch and PR URL must all match. A signature or a link alone is insufficient.

Drafts, forks, mixed authorship, unverified agent runs, requested changes, deletions and changes outside those paths stay open for review. The privileged verification job checks out `main` and reads PR metadata. It never runs the PR’s code with the merge key.

### Troubleshooting and verification

- Check the latest commit’s Actions results, especially after a rebase. A verifier may finish early while another check runs. The next successful workflow completion triggers another evaluation.
- To recheck a Dependabot PR, run **Auto-merge Dependabot** on `main` with `pr_number`. This can approve and merge the PR. For bridge changes, rerun the affected CI workflow after resolving a transient failure.
- To check Cursor access without launching an agent or merging anything, run **Auto-merge bridge** manually on `main`. It only requests the agent list. Store the account’s `CURSOR_API_KEY` as a repository Actions secret and install the Cursor integration on this repository.
- [Publish reviewed wrapper](.github/workflows/release.yml) is a separate manual operation. It verifies the Linux pin, builds the source archive and checksum manifest, and attests the assets. Merging a PR does not publish a release or restart a running bridge.

### Repository setup

Give the merge App **Workflows** write permission for Actions updates and accept the permission on its single-repository installation.

The pin job uses a dedicated GitHub App. Register a private App with webhooks inactive, grant **Contents** and **Pull requests** read/write, and install it on this repository alone. Add its **Client ID** as the Actions repository variable `KEET_PIN_APP_CLIENT_ID` and its generated private key as the Actions repository secret `KEET_PIN_APP_PRIVATE_KEY`. GitHub grants Metadata read automatically. Keep the App off the bypass list for the `main` ruleset.

Run **Upstream compatibility** on `main` with **Verify the pin App credentials without opening a pull request** selected to validate the installation and repository scope. The scheduled job uses a short-lived token to push a pin-only branch and open its PR. The App-authored PR triggers normal CI. The built-in token continues to handle release publishing and issue reporting.

To automatically approve and merge qualified pin PRs, register a second private GitHub App (distinct from the opener App, because a PR author cannot approve its own PR) with webhooks inactive, grant **Contents** and **Pull requests** read/write, and install it on this repository alone:

1. Set the Actions repository variable `KEET_PIN_APP_LOGIN` to the opener App's bot login (for example, `dykiu-keet-pin-updates[bot]`).
2. Set the Actions repository variable `KEET_PIN_MERGE_APP_CLIENT_ID` to the merge App's **Client ID** and the Actions repository secret `KEET_PIN_MERGE_APP_PRIVATE_KEY` to its generated private key.
3. Add the merge App to the `main` ruleset bypass list with **Pull requests only** (leaving the opener App off the bypass list so only PR merges are permitted and direct pushes remain blocked), and keep **Allow squash merging** enabled in repository settings.
4. Run **Auto-merge pin PR** on `main` with **Verify the pin merge App credentials without approving or merging** selected to validate the installation and repository scope.

The official download URL serves the publisher's current bytes. A digest identifies exactly what passed the test. Replaying a previous candidate requires retained or publisher-hosted matching bytes. Keep release credentials and runtime data outside the public repository.


### Verify a release before staging it

Download `keet-bridge-source.tar.gz` and `SHA256SUMS` from the same release. Resolve its tag to the full reviewed commit SHA and use a trusted copy of the verifier. The GitHub CLI must support the attestation `--source-ref` and `--source-digest` flags.

```sh
bash scripts/verify-wrapper-release.sh OWNER/REPOSITORY /path/to/downloaded-assets FULL_COMMIT_SHA
```

The verifier checks the archive against the checksum manifest and checks the archive's GitHub attestation against the repository, release workflow, `main` ref, and exact commit. Stage the verified archive in a new directory and retain the previous release. Activation requires a separate deployment decision.
