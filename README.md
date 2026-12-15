# Keet message bridge

The bridge connects a Keet room to a messaging agent through a local Unix socket. The connector launches a separately acquired Keet worker and maps its room, history, send, and subscription APIs onto the generic bridge interface. It uses a dedicated store and an explicitly allowed room.

- `source/bridge-framework` contains the bot, provider clients, socket protocol, and synthetic demo.
- `source/keet-connector` contains the current-engine worker launcher, RPC compatibility profiles, normalized message connector, and disposable smoke test.
- [Platform pins](compat/) identify the tested Keet download and worker by SHA-256. The app version describes the package. The core version and ABI come from its worker.

Keep runtime configuration, credentials, identities, stores and logs outside the repository.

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

## Platform support

| Platform | Keet package | What CI verifies |
| --- | --- | --- |
| Linux x64 | AppImage | Worker and bridge tests, Unix socket messaging, release packaging |
| macOS ARM64 | DMG | Worker and bridge tests, Unix socket messaging |
| Windows x64 | MSIX | Worker startup, portable tests and direct connector messaging |

The standalone bridge service requires a Unix socket and POSIX file permissions. Windows support currently covers the connector only. All three platforms use disposable stores to test the RPC contract, room operations and message delivery.

## GitHub maintenance

Dependabot proposes dependency updates. Automated checks test the bridge and compare each proposed Keet pin with the official download on the corresponding platform. Eligible updates and verified repairs can merge after CI passes. A merge does not publish a release or restart a running bridge.

## Security

[Report a vulnerability privately](https://github.com/dyKiU/keet-bot/security/advisories/new). Include the affected version, platform and reproduction steps using synthetic data. Keep credentials, room invitations, personal messages and private logs out of reports, issues and pull requests.

### Verify a release before staging it

Download `keet-bridge-source.tar.gz` and `SHA256SUMS` from the same release. Resolve its tag to the full reviewed commit SHA and use a trusted copy of the verifier. The GitHub CLI must support the attestation `--source-ref` and `--source-digest` flags.

```sh
bash scripts/verify-wrapper-release.sh OWNER/REPOSITORY /path/to/downloaded-assets FULL_COMMIT_SHA
```

The verifier checks the archive against the checksum manifest and checks the archive's GitHub attestation against the repository, release workflow, `main` ref, and exact commit. Stage the verified archive in a new directory and retain the previous release. Activation requires a separate deployment decision.
