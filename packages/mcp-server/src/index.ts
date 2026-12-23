#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ResearchWorkspace } from '@iota-research/workspace';
import { loadOrCreateBridgeToken } from './auth.js';
import { ExtensionBridge } from './bridge.js';
import { createResearchMcpServer } from './server.js';

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid BRIDGE_PORT value: "${raw}"`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const workspace = new ResearchWorkspace();
  await workspace.init();

  const tokenInfo = await loadOrCreateBridgeToken();
  const port = parsePort(process.env.BRIDGE_PORT, 17392);

  const bridge: ExtensionBridge = new ExtensionBridge({
    port,
    token: tokenInfo.token,
    uiHandlers: {
      getState: async () => ({
        session: await workspace.getActiveSessionSummary(),
        activity: bridge.activity,
      }),
      getResearchLog: async (sessionId) => {
        const log = await workspace.getResearchLog(sessionId);
        return {
          sessionSummary: log.sessionSummary,
          markdown: log.markdown,
        };
      },
      exportDataset: async ({ format, sessionId }) => {
        return workspace.exportDataset({
          format,
          sessionId,
          saveToWorkspace: true,
        });
      },
    },
  });

  await bridge.start();
  console.error(
    `[iota] Workspace dataDir=${workspace.dataDir} bridge=ws://127.0.0.1:${bridge.port} tokenSource=${tokenInfo.source}${tokenInfo.tokenPath ? ` (${tokenInfo.tokenPath})` : ''}`
  );

  const mcpServer = createResearchMcpServer({ workspace, bridge });
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  const shutdown = async () => {
    await mcpServer.close();
    await bridge.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  console.error('[iota] Fatal startup error:', error);
  process.exit(1);
});
