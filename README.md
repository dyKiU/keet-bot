# Keet message bridge

The bridge connects a Keet room to a messaging agent through a local Unix socket. The connector launches a separately acquired Keet worker and maps its room, history, send, and subscription APIs onto the generic bridge interface. It uses a dedicated store and an explicitly allowed room.

- `source/bridge-framework` contains the bot, provider clients, socket protocol, and synthetic demo.
- `source/keet-connector` contains the current-engine worker launcher, RPC compatibility profiles, normalized message connector, and disposable smoke test.
- `compat/linux-x64.json` records the qualified Linux AppImage release. The app version describes the Keet package, while the core version and ABI come from its worker.

The framework is the existing V2 message bridge used by the Keet connector. The first source snapshot uses fresh Git history. Runtime configuration, credentials, identities, stores, logs, and environment-specific integrations belong outside this repository.

The two packages carry the contributors' ISC license. Keet and its runtime are third-party software and are acquired independently from their publisher.

## Local development

Requires Node 22 or newer. From the repository root:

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

- **Bridge CI** checks the indexed source, runs `npm audit --audit-level=high`, both test suites and typechecks, and the generic socket demo.
- **Dependency audit** runs weekly on Mondays at 07:17 UTC (and supports manual dispatch) to audit both npm lockfiles and open or update a single tracking issue if any high or critical vulnerabilities are found. Failed audits and invalid npm responses fail the job. **Dependabot** (`.github/dependabot.yml`) opens weekly update PRs for both npm packages and GitHub Actions.
- **Auto-merge Dependabot** approves and squash-merges verified single-commit Dependabot updates including major versions. Only the matching package manifest and lockfile or pinned GitHub Actions reference changes are eligible. Bridge CI must pass on the exact head, along with upstream qualification when applicable. The merge App needs Workflows write access for Actions updates. Dispatch on main with `pr_number` to recheck an existing PR.
- **Upstream compatibility** runs daily at 06:17 UTC and supports manual dispatch. Its disposable Linux runner downloads the official x64 AppImage, hashes the archive and worker, checks the RPC contract, and exercises boot, swarm, room operations, and a normalized socket round trip. It emits an allowlisted JSON summary. New compatible bytes produce a pin PR. On `keet/pin-*` PRs, qualification passes only when the latest tested Linux build matches every proposed pin field. Apple Silicon changes require manual review. RPC contract mismatches produce one issue per digest. A maintainer can request a repair agent from a manual run. A download, layout, worker start, or networking failure is reported as blocked for review.
- **Auto-merge pin PR** runs on `main` via `workflow_run` after **Bridge CI** and **Upstream compatibility** complete on a `keet/pin-*` pull request (and supports manual dispatch with `pr_number`). It never checks out pull request code. When configured, it verifies that the PR is open, non-draft, from this repository (not a fork), authored by the pin App (`KEET_PIN_APP_LOGIN`), on a `keet/pin-<64 hex>` branch with a single non-merge commit, modifies only `compat/linux-x64.json` in place with only version/hash fields (`appVersion`, `archiveSha256`, `workerSha256`, `coreVersion`) changed and `archiveSha256` matching the branch digest, and has passing `tests` and `qualify` checks from GitHub Actions on the exact head SHA. It then approves and squash-merges the verified head commit and deletes the branch. If the merge App is not configured, the job skips cleanly.
- **Publish reviewed wrapper** runs manually on `main`. It repeats verification and publishes the source archive and `SHA256SUMS` from the verified commit after the official artifact matches the qualified pin. GitHub attests both assets before the draft release is published. Merging a pin PR does not automatically dispatch a release.

### Repository setup

The pin job uses a dedicated GitHub App. Register a private App with webhooks inactive, grant **Contents** and **Pull requests** read/write, and install it on this repository alone. Add its **Client ID** as the Actions repository variable `KEET_PIN_APP_CLIENT_ID` and its generated private key as the Actions repository secret `KEET_PIN_APP_PRIVATE_KEY`. GitHub grants Metadata read automatically. Keep the App off the bypass list for the `main` ruleset.

Run **Upstream compatibility** on `main` with **Verify the pin App credentials without opening a pull request** selected to validate the installation and repository scope. The scheduled job uses a short-lived token to push a pin-only branch and open its PR. The App-authored PR triggers normal CI. The built-in token continues to handle release publishing and issue reporting.

To automatically approve and merge qualified pin PRs, register a second private GitHub App (distinct from the opener App, because a PR author cannot approve its own PR) with webhooks inactive, grant **Contents** and **Pull requests** read/write, and install it on this repository alone:

1. Set the Actions repository variable `KEET_PIN_APP_LOGIN` to the opener App's bot login (for example, `dykiu-keet-pin-updates[bot]`).
2. Set the Actions repository variable `KEET_PIN_MERGE_APP_CLIENT_ID` to the merge App's **Client ID** and the Actions repository secret `KEET_PIN_MERGE_APP_PRIVATE_KEY` to its generated private key.
3. Add the merge App to the `main` ruleset bypass list with **Pull requests only** (leaving the opener App off the bypass list so only PR merges are permitted and direct pushes remain blocked), and keep **Allow squash merging** enabled in repository settings.
4. Run **Auto-merge pin PR** on `main` with **Verify the pin merge App credentials without approving or merging** selected to validate the installation and repository scope.

Code PRs from contributors and repair agents always stay on maintainer review and are never auto-merged. Linux x64 qualification updates only `compat/linux-x64.json`; Apple Silicon hosts continue checking `compat/darwin-arm64.json` at startup until that platform pin is qualified separately.

For optional automated repairs, install the Cursor/Grok Build GitHub integration on this repository and set a repo-specific `CURSOR_API_KEY`. Select **Launch a repair agent** when manually running Upstream compatibility on `main`. The agent receives the public repository, immutable candidate digests, and the compatibility issue link. Review the draft PR before merge and dispatch publishing separately.

The official download URL serves the publisher's current bytes. A digest identifies exactly what passed the test. Replaying a previous candidate requires retained or publisher-hosted matching bytes. Keep release credentials and runtime data outside the public repository.


### Verify a release before staging it

Download `keet-bridge-source.tar.gz` and `SHA256SUMS` from the same release. Resolve its tag to the full reviewed commit SHA and use a trusted copy of the verifier. The GitHub CLI must support the attestation `--source-ref` and `--source-digest` flags.

```sh
bash scripts/verify-wrapper-release.sh OWNER/REPOSITORY /path/to/downloaded-assets FULL_COMMIT_SHA
```

The verifier checks the archive against the checksum manifest and checks the archive's GitHub attestation against the repository, release workflow, `main` ref, and exact commit. Stage the verified archive in a new directory and retain the previous release. Activation requires a separate deployment decision.
