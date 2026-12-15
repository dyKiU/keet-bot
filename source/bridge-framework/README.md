# V2 message bridge

A generic messaging-to-agent framework. Providers, commands, session state, delivery guards and the bot loop communicate through a normalized `MessageConnector`. No application engine, RPC codec, room keys, invitations or extracted application assets are included.

Requires Node 20 or newer. Run `npm ci`, `npm test`, `npm run typecheck` and `npm run demo`. The demo uses an in-memory connector and a real local Unix socket, with no external account.

Run `keet-bridge bot --socket /absolute/private-dir/messages.sock --room-id ROOM --base-url http://127.0.0.1:8642/v1 --model hermes-agent --state-dir /absolute/private-dir/bot-state`. Supply credentials through the environment, never source files. `--native-forward` asks the connector to forward the original message privately; configure the connector backend separately.

## Connector boundary

Implement `src/messaging/connector.ts`: room metadata, normalized history, send, subscriptions and optional forwarding. `serveMessageConnector` exposes this interface to `socketMessageConnector` over an owner-only Unix socket. The directory must be owned by the current user with mode 700; the socket is mode 600. Requests are restricted to explicitly allowed rooms and validated message fields. Voice metadata excludes application URLs and capabilities. Room identifiers and message content remain private runtime data and must not be published.

Transport-specific engines belong in a separate private repository/process. The public framework has no dependency on that repository. The private connector may depend on this framework. A connector service owns its engine store; never start two engines against the same store.

This repository begins with a fresh Git history. The source is independent bridge code, but a fresh history and separation do not establish permission to use or redistribute another application's interfaces. Review provenance and licenses before publishing.
