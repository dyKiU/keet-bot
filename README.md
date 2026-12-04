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

For a real connection, use your own Keet identity and an existing room in a dedicated store. Supply paths and room selection at runtime. The socket parent directory must be owned by the user and mode 700.

```sh
npm --prefix source/keet-connector run serve -- \
  --app-root /path/to/keet/resources/app --store /path/to/private/bridge-store \
  --socket /path/to/private/run/messages.sock --room ROOM_ID
```

See the framework package for bot and provider configuration.

## GitHub maintenance

- **Bridge CI** checks the indexed source, both test suites and typechecks, and the generic socket demo.
- **Upstream compatibility** runs daily at 06:17 UTC and supports manual dispatch. Its disposable Linux runner downloads the official x64 AppImage, hashes the archive and worker, checks the RPC contract, and exercises boot, swarm, room operations, and a normalized socket round trip. It emits an allowlisted JSON summary. New compatible bytes produce a pin PR. RPC contract mismatches produce one issue per digest. A maintainer can request a repair agent from a manual run. A download, layout, worker start, or networking failure is reported as blocked for review.
- **Publish reviewed wrapper** runs manually on `main`. It repeats verification and publishes a source archive from the verified commit after the official artifact matches the qualified pin. Private deployments can poll GitHub Releases.

### Repository setup

Enable GitHub Actions and allow Actions to create pull requests. The pin and publishing jobs use the repository's built-in `GITHUB_TOKEN` with job-specific permissions. The pin job dispatches CI and qualification directly on its pin branch, because GitHub can hold the checks triggered by a token-created PR for approval. Automated updates only propose a qualified pin. Code PRs from contributors and repair agents go through maintainer review, and merging stays a maintainer action.

For optional automated repairs, install the Cursor/Grok Build GitHub integration on this repository and set a repo-specific `CURSOR_API_KEY`. Select **Launch a repair agent** when manually running Upstream compatibility on `main`. The agent receives the public repository, immutable candidate digests, and the compatibility issue link. Review the draft PR before merge and dispatch publishing separately.

The official download URL serves the publisher's current bytes. A digest identifies exactly what passed the test. Replaying a previous candidate requires retained or publisher-hosted matching bytes. Keep release credentials and runtime data outside the public repository.
