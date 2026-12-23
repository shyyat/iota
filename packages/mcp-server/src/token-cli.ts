#!/usr/bin/env node
import { getDefaultDataDir } from '@iota-research/workspace';
import { loadOrCreateBridgeToken } from './auth.js';

async function main(): Promise<void> {
  const tokenInfo = await loadOrCreateBridgeToken();
  const port = process.env.BRIDGE_PORT || '17392';
  console.log('Iota — Local Research Bridge Configuration');
  console.log('------------------------------------------');
  console.log(`WebSocket URL : ws://127.0.0.1:${port}`);
  console.log(`Auth Token    : ${tokenInfo.token}`);
  console.log(`Token Source  : ${tokenInfo.source}${tokenInfo.tokenPath ? ` (${tokenInfo.tokenPath})` : ''}`);
  console.log(`Data Directory: ${getDefaultDataDir()}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
