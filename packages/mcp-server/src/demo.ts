#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WebSocket } from 'ws';
import { ResearchWorkspace } from '@iota-research/workspace';
import { ExtensionBridge } from './bridge.js';
import { createResearchMcpServer } from './server.js';

function parseToolOutput(result: { content: Array<{ type: string; text?: string }> }) {
  return JSON.parse(result.content[0]?.text ?? '{}');
}

async function runDemo(): Promise<void> {
  const demoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-research-demo-'));
  const token = 'demo-bridge-token-0123456789abcdef';
  const workspace = new ResearchWorkspace(demoDir);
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
  const client = new Client({ name: 'demo-agent', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  const extSocket = await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: { Origin: 'chrome-extension://demoextensionid' },
    });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'auth_ok') {
        resolve(ws);
      }
    });
    ws.on('error', reject);
  });

  extSocket.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8'));
    if (msg.type !== 'request') {
      return;
    }
    const pages: Record<string, { title: string; text: string; headers: string[]; rows: string[][] }> = {
      'https://db-specs.example.org/sqlite': {
        title: 'SQLite Technical Profile',
        text: 'SQLite is an embedded relational database engine using B-tree storage and released into the public domain.',
        headers: ['Property', 'Value'],
        rows: [
          ['License', 'Public Domain'],
          ['Storage Engine', 'B-tree'],
          ['Deployment', 'Embedded'],
        ],
      },
      'https://db-specs.example.org/duckdb': {
        title: 'DuckDB Technical Profile',
        text: 'DuckDB is an in-process analytical database management system licensed under MIT.',
        headers: ['Property', 'Value'],
        rows: [
          ['License', 'MIT'],
          ['Storage Engine', 'Columnar'],
          ['Deployment', 'In-process'],
        ],
      },
    };

    const currentUrl =
      typeof msg.params.url === 'string'
        ? msg.params.url
        : 'https://db-specs.example.org/sqlite';
    const page = pages[currentUrl] ?? pages['https://db-specs.example.org/sqlite'];

    if (msg.method === 'get_tabs') {
      extSocket.send(
        JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: {
            tabs: [
              {
                id: 1,
                windowId: 1,
                title: page.title,
                url: currentUrl,
                active: true,
                accessible: true,
              },
            ],
          },
        })
      );
    } else if (msg.method === 'navigate') {
      extSocket.send(
        JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: { tabId: 1, url: currentUrl, title: page.title, status: 'complete' },
        })
      );
    } else if (msg.method === 'get_page_content') {
      extSocket.send(
        JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: {
            tabId: 1,
            url: currentUrl,
            title: page.title,
            collectedAt: new Date().toISOString(),
            headings: [{ level: 1, text: page.title }],
            text: page.text,
            totalTextLength: page.text.length,
            offset: 0,
            nextOffset: null,
            hasMore: false,
            metadata: { language: 'en' },
          },
        })
      );
    } else if (msg.method === 'extract_tables') {
      extSocket.send(
        JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: {
            tabId: 1,
            url: currentUrl,
            title: page.title,
            collectedAt: new Date().toISOString(),
            totalTables: 1,
            tables: [
              {
                index: 0,
                caption: `${page.title} Specs`,
                headers: page.headers,
                rows: page.rows,
                totalRows: page.rows.length,
                offset: 0,
                truncated: false,
              },
            ],
          },
        })
      );
    } else if (msg.method === 'get_page_links') {
      extSocket.send(
        JSON.stringify({
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: {
            tabId: 1,
            url: currentUrl,
            title: page.title,
            collectedAt: new Date().toISOString(),
            totalLinks: 1,
            offset: 0,
            hasMore: false,
            links: [
              {
                text: 'DuckDB Profile',
                href: 'https://db-specs.example.org/duckdb',
                isExternal: false,
              },
            ],
          },
        })
      );
    }
  });

  try {
    console.log('1. Starting research session...');
    const session = parseToolOutput(
      (await client.callTool({
        name: 'start_research',
        arguments: {
          topic: 'Embedded Database Engines',
          instructions:
            'Collect license and storage engine tables from primary technical profiles. Discard marketing opinions.',
        },
      })) as any
    );
    console.log(`   Session ID: ${session.session.id}`);

    console.log('2. Inspecting browser tabs & extracting first page...');
    await client.callTool({ name: 'get_browser_tabs', arguments: {} });
    const nav1 = parseToolOutput(
      (await client.callTool({
        name: 'navigate_browser',
        arguments: { url: 'https://db-specs.example.org/sqlite', tabId: 1 },
      })) as any
    );
    const page1 = parseToolOutput(
      (await client.callTool({
        name: 'get_page_content',
        arguments: { tabId: 1 },
      })) as any
    );
    const tables1 = parseToolOutput(
      (await client.callTool({
        name: 'extract_tables',
        arguments: { tabId: 1 },
      })) as any
    );

    console.log('3. Saving structured finding and recording discarded item...');
    await client.callTool({
      name: 'save_finding',
      arguments: {
        kind: 'table',
        title: 'SQLite Technical Specifications',
        content: page1.text,
        sourceUrl: nav1.url,
        sourceTitle: nav1.title,
        tags: ['embedded', 'oltp'],
        tableData: {
          headers: tables1.tables[0].headers,
          rows: tables1.tables[0].rows,
        },
      },
    });

    await client.callTool({
      name: 'discard_finding',
      arguments: {
        summary: 'Forum thread arguing SQLite is faster than everything',
        reason: 'Anecdotal claim without reproducible benchmark setup.',
        sourceUrl: 'https://forum.example.org/thread-19',
      },
    });

    console.log('4. Exporting dataset (JSON, JSONL, CSV, Markdown)...');
    for (const format of ['json', 'jsonl', 'csv', 'markdown'] as const) {
      const exported = parseToolOutput(
        (await client.callTool({
          name: 'export_dataset',
          arguments: { format, includeDiscarded: true },
        })) as any
      );
      console.log(`   [${format}] ${exported.recordCount} record(s) -> ${exported.savedPath}`);
    }

    console.log('5. Finishing research session...');
    const finished = parseToolOutput(
      (await client.callTool({
        name: 'finish_research',
        arguments: { summaryNote: 'Demonstration dataset completed.' },
      })) as any
    );
    console.log(`   Research document: ${finished.researchLogPath}`);
  } finally {
    extSocket.close();
    await client.close();
    await mcpServer.close();
    await bridge.close();
  }
}

runDemo().catch((error) => {
  console.error(error);
  process.exit(1);
});
