import { socketMessageConnector } from '../src/messaging/socket-connector.ts';
import { runAgentLoop } from '../src/runtime/agent-loop.ts';
const [socket, roomId, marker] = process.argv.slice(2);
if (!socket || !roomId || !marker) throw new Error('socket, room and marker required');
const connector = socketMessageConnector(socket);
const abort = new AbortController();
const timer = setTimeout(() => abort.abort(), 20000);
let first = true; let delivered = false;
const history = connector.history.bind(connector); const send = connector.send.bind(connector);
connector.history = async (...args) => { const messages = await history(...args); if (first) { first = false; console.log('smoke-client-ready'); } return messages; };
connector.send = async (room, text) => { const result = await send(room, text); if (text === `[bridge] ${marker}-reply` && result.ok) { delivered = true; abort.abort(); } return result; };
try { await runAgentLoop(connector, { roomId, pollMs: 100, signal: abort.signal, provider: {id: 'isolated-smoke', async *reply(context) { if (context.text !== marker) throw new Error('unexpected fixture'); yield `${marker}-reply`; }} }); }
finally { clearTimeout(timer); }
if (!delivered) throw new Error('reply not delivered');
