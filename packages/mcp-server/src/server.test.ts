import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WebSocket } from 'ws';
import { ResearchWorkspace } from '@iota-research/workspace';
import { ExtensionBridge } from './bridge.js';
import { createResearchMcpServer } from './server.js';

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content[0];
  assert.equal(first?.type, 'text');
  return JSON.parse(first.text ?? '{}');
}

test('MCP server + authenticated WebSocket bridge execute full research workflow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-research-srv-'));
  const token = 'test-secret-token-1234567890abcdef';
  const workspace = new ResearchWorkspace(tmpDir);
  await workspace.init();

  const bridge: ExtensionBridge = new ExtensionBridge({
    port: 0,
    token,
    uiHandlers: {
      getState: async () => ({
        session: await workspace.getActiveSessionSummary(),
        activity: bridge.activity,
      }),
      getResearchLog: async (sessionId) => workspace.getResearchLog(sessionId),
      exportDataset: async ({ format, sessionId }) =>
        workspace.exportDataset({ format, sessionId }),
    },
    logger: () => {},
  });

  const port = await bridge.start();
  const mcpServer = createResearchMcpServer({ workspace, bridge });
  const client = new Client({ name: 'test-client', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  let extSocket: WebSocket | null = null;

  try {
    // 1. Disallow web origin (CSWSH protection)
    await new Promise<void>((resolve) => {
      const badOrigin = new WebSocket(`ws://127.0.0.1:${port}`, {
        headers: { Origin: 'https://evil.example' },
      });
      badOrigin.on('error', () => resolve());
      badOrigin.on('unexpected-response', () => resolve());
    });

    // 2. Reject invalid auth token
    await new Promise<void>((resolve) => {
      const badAuth = new WebSocket(`ws://127.0.0.1:${port}`);
      badAuth.on('open', () => {
        badAuth.send(JSON.stringify({ type: 'auth', token: 'wrong-token' }));
      });
      badAuth.on('close', (code) => {
        assert.equal(code, 4003);
        resolve();
      });
    });

    // 3. Connect authenticated simulated extension
    extSocket = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
        headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
      });
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'auth_ok') {
          resolve(ws);
        } else if (msg.type === 'auth_error') {
          reject(new Error(msg.message));
        }
      });
      ws.on('error', reject);
    });

    extSocket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type !== 'request') {
        return;
      }
      if (msg.method === 'get_tabs') {
        extSocket?.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            data: {
              tabs: [
                {
                  id: 101,
                  windowId: 1,
                  title: 'Energy Storage Report',
                  url: 'https://energy.example.org/report',
                  active: true,
                  accessible: true,
                },
                {
                  id: 102,
                  windowId: 1,
                  title: 'Extensions',
                  url: 'chrome://extensions',
                  active: false,
                  accessible: false,
                },
              ],
            },
          })
        );
      } else if (msg.method === 'navigate') {
        extSocket?.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            data: {
              tabId: 101,
              url: msg.params.url,
              title: 'Battery Cost Dataset 2026',
              status: 'complete',
            },
          })
        );
      } else if (msg.method === 'get_page_content') {
        extSocket?.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            data: {
              tabId: 101,
              url: 'https://energy.example.org/dataset',
              title: 'Battery Cost Dataset 2026',
              collectedAt: '2026-12-23T00:00:00.000Z',
              headings: [{ level: 1, text: 'Battery Cost Dataset 2026' }],
              text: 'Pack prices dropped to $105/kWh in 2026.',
              totalTextLength: 42,
              offset: 0,
              nextOffset: null,
              hasMore: false,
              metadata: { author: 'Energy Lab' },
            },
          })
        );
      } else if (msg.method === 'get_page_links') {
        extSocket?.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            data: {
              tabId: 101,
              url: 'https://energy.example.org/dataset',
              title: 'Battery Cost Dataset 2026',
              collectedAt: '2026-12-23T00:00:00.000Z',
              totalLinks: 1,
              offset: 0,
              hasMore: false,
              links: [
                {
                  text: 'Raw Appendix',
                  href: 'https://energy.example.org/appendix',
                  isExternal: false,
                },
              ],
            },
          })
        );
      } else if (msg.method === 'extract_tables') {
        extSocket?.send(
          JSON.stringify({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            data: {
              tabId: 101,
              url: 'https://energy.example.org/dataset',
              title: 'Battery Cost Dataset 2026',
              collectedAt: '2026-12-23T00:00:00.000Z',
              totalTables: 1,
              tables: [
                {
                  index: 0,
                  caption: 'Pack Pricing',
                  headers: ['Year', 'USD/kWh'],
                  rows: [
                    ['2025', '115'],
                    ['2026', '105'],
                  ],
                  totalRows: 2,
                  offset: 0,
                  truncated: false,
                },
              ],
            },
          })
        );
      }
    });

    // Reject file:// URL navigation
    const badNav = await client.callTool({
      name: 'navigate_browser',
      arguments: { url: 'file:///etc/passwd' },
    });
    assert.equal(badNav.isError, true);

    const startRes = parseToolJson(
      (await client.callTool({
        name: 'start_research',
        arguments: {
          topic: 'Battery Pack Pricing',
          instructions: 'Collect verified pack pricing tables and exclude forecasts.',
        },
      })) as any
    );
    assert.equal(startRes.session.status, 'active');

    const tabsRes = parseToolJson(
      (await client.callTool({
        name: 'get_browser_tabs',
        arguments: {},
      })) as any
    );
    assert.equal(tabsRes.totalTabs, 1);
    assert.equal(tabsRes.tabs[0].id, 101);

    const navRes = parseToolJson(
      (await client.callTool({
        name: 'navigate_browser',
        arguments: { url: 'https://energy.example.org/dataset', tabId: 101 },
      })) as any
    );
    assert.equal(navRes.status, 'complete');

    const contentRes = parseToolJson(
      (await client.callTool({
        name: 'get_page_content',
        arguments: { tabId: 101 },
      })) as any
    );
    assert.match(contentRes.text, /\$105\/kWh/);

    const linksRes = parseToolJson(
      (await client.callTool({
        name: 'get_page_links',
        arguments: { tabId: 101 },
      })) as any
    );
    assert.equal(linksRes.links.length, 1);

    const tablesRes = parseToolJson(
      (await client.callTool({
        name: 'extract_tables',
        arguments: { tabId: 101 },
      })) as any
    );
    assert.equal(tablesRes.tables[0].rows.length, 2);

    const savedRes = parseToolJson(
      (await client.callTool({
        name: 'save_finding',
        arguments: {
          kind: 'table',
          title: 'Battery Pack Pricing 2025-2026',
          content: 'Historical battery pack costs per kWh.',
          sourceUrl: tablesRes.url,
          sourceTitle: tablesRes.title,
          tags: ['pricing', 'batteries'],
          tableData: {
            headers: tablesRes.tables[0].headers,
            rows: tablesRes.tables[0].rows,
          },
        },
      })) as any
    );
    assert.equal(savedRes.saved, true);

    const discardedRes = parseToolJson(
      (await client.callTool({
        name: 'discard_finding',
        arguments: {
          summary: '2030 speculative analyst estimate',
          reason: 'Instructions exclude forecasts.',
          sourceUrl: 'https://energy.example.org/dataset',
        },
      })) as any
    );
    assert.equal(discardedRes.saved, true);

    const searchRes = parseToolJson(
      (await client.callTool({
        name: 'search_collected_data',
        arguments: { query: '105', includeDiscarded: true },
      })) as any
    );
    assert.equal(searchRes.totalCollectedMatches, 1);

    const logRes = parseToolJson(
      (await client.callTool({
        name: 'get_research_log',
        arguments: {},
      })) as any
    );
    assert.match(logRes.markdown, /Battery Pack Pricing 2025-2026/);
    assert.match(logRes.markdown, /2030 speculative analyst estimate/);

    const csvExportRes = parseToolJson(
      (await client.callTool({
        name: 'export_dataset',
        arguments: { format: 'csv' },
      })) as any
    );
    assert.equal(csvExportRes.recordCount, 1);
    assert.match(csvExportRes.content, /https:\/\/energy\.example\.org\/dataset/);

    const finishRes = parseToolJson(
      (await client.callTool({
        name: 'finish_research',
        arguments: { summaryNote: 'Dataset verified and exported.' },
      })) as any
    );
    assert.equal(finishRes.session.status, 'finished');
  } finally {
    extSocket?.close();
    await client.close();
    await mcpServer.close();
    await bridge.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
