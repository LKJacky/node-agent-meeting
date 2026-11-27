#!/usr/bin/env node
// Join the bus named by NODE_AGENT_BUS_URL and serve the meeting room package.
import { fileURLToPath } from 'node:url';
import { servePackage } from '@node-agent/sdk';

if (process.argv.includes('--tls-insecure')) process.env.NODE_AGENT_TLS_INSECURE = '1';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUS_URL = process.env.NODE_AGENT_BUS_URL?.trim() || 'ws://127.0.0.1:8788';

function untilStopped(): Promise<void> {
  return new Promise((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
}

let host: Awaited<ReturnType<typeof servePackage>>;
try {
  host = await servePackage(ROOT);
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`meeting failed to join ${BUS_URL}: ${reason}`);
  process.exit(1);
}

console.log(`meeting: joined ${BUS_URL}`);

await untilStopped();
await host.stop();
process.exit(0);
