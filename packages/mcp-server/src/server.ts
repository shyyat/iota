import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  isHttpUrl,
  type BrowserTabInfo,
  type ExtractedPage,
  type PageLinksResult,
  type PageTablesResult,
} from '@iota-research/shared';
import type { ResearchWorkspace } from '@iota-research/workspace';
import type { ExtensionBridge } from './bridge.js';

export interface ResearchServerDependencies {
  workspace: ResearchWorkspace;
  bridge: ExtensionBridge;
}

function toolOk(data: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
    structuredContent: data,
  };
}

function isValidHttpOrHttpsUrl(value: string): boolean {
  return isHttpUrl(value.trim());
}

export function createResearchMcpServer(
  deps: ResearchServerDependencies
): McpServer {
  const { workspace, bridge } = deps;

  const server = new McpServer({
    name: 'iota',
    version: '0.1.0',
  });

  server.registerTool(
    'start_research',
    {
      title: 'Start Research Session',
      description:
        'Start a new persistent research session with a topic and research instructions. Creates the session directory and initial Markdown research document.',
      inputSchema: {
        topic: z
          .string()
          .trim()
          .min(1, 'Topic must not be empty')
          .max(300)
          .describe('Main topic or question for this research session.'),
        instructions: z
          .string()
          .trim()
          .min(1, 'Instructions must not be empty')
          .max(4000)
          .describe(
            'Scope, criteria for what to collect vs. discard, and dataset structure instructions.'
          ),
      },
    },
    async ({ topic, instructions }) => {
      const started = await workspace.startSession({ topic, instructions });
      bridge.broadcastState(started.summary, `Started session: ${topic}`);
      return toolOk({
        session: started.session,
        summary: started.summary,
        researchLogPath: started.researchLogPath,
        bridgeConnected: bridge.isConnected,
      });
    }
  );

  server.registerTool(
    'get_browser_tabs',
    {
      title: 'Get Browser Tabs',
      description:
        'List browser tabs currently open in Chromium, indicating which HTTP/HTTPS tabs are accessible for extraction.',
      inputSchema: {
        includeRestricted: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'Include non-HTTP tabs (such as chrome:// or extension pages) marked as accessible: false.'
          ),
      },
    },
    async ({ includeRestricted }) => {
      const result = await bridge.callExtension<{ tabs: BrowserTabInfo[] }>(
        'get_tabs',
        {}
      );
      const tabs = includeRestricted
        ? result.tabs
        : result.tabs.filter((t) => t.accessible);
      return toolOk({
        totalTabs: tabs.length,
        tabs,
      });
    }
  );

  server.registerTool(
    'navigate_browser',
    {
      title: 'Navigate Browser Tab',
      description:
        'Navigate a browser tab (or open a new tab) to an HTTP/HTTPS URL and wait for page load. Does not bypass logins, paywalls, or anti-bot gates.',
      inputSchema: {
        url: z
          .string()
          .trim()
          .refine(
            isValidHttpOrHttpsUrl,
            'Only http:// and https:// URLs are permitted.'
          )
          .describe('Destination HTTP or HTTPS URL.'),
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Target tab ID. Omit to use the active tab or create one.'),
        createNewTab: z
          .boolean()
          .optional()
          .default(false)
          .describe('Open a new tab instead of reusing an existing tab.'),
        waitForLoad: z
          .boolean()
          .optional()
          .default(true)
          .describe('Wait until the page finishes loading before returning.'),
      },
    },
    async ({ url, tabId, createNewTab, waitForLoad }) => {
      const navResult = await bridge.callExtension<{
        tabId: number;
        url: string;
        title: string;
        status: string;
      }>('navigate', {
        url: url.trim(),
        ...(tabId !== undefined ? { tabId } : {}),
        createNewTab,
        waitForLoad,
      });

      const summary = await workspace.recordSourceVisit({
        url: navResult.url,
        title: navResult.title,
      });
      if (summary) {
        bridge.broadcastState(summary, `Navigated to ${navResult.url}`);
      }

      return toolOk(navResult as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'get_page_content',
    {
      title: 'Get Page Content',
      description:
        'Extract title, URL, headings hierarchy, readable main text (paginated via offset/maxChars for long pages), metadata, and access-restriction status from a browser tab.',
      inputSchema: {
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Target tab ID. Defaults to the currently active tab.'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .default(0)
          .describe('Character offset into extracted readable text.'),
        maxChars: z
          .number()
          .int()
          .min(500)
          .max(100000)
          .optional()
          .default(20000)
          .describe('Maximum characters of readable text to return per call.'),
      },
    },
    async ({ tabId, offset, maxChars }) => {
      const page = await bridge.callExtension<ExtractedPage>(
        'get_page_content',
        {
          ...(tabId !== undefined ? { tabId } : {}),
          offset,
          maxChars,
        }
      );

      const summary = await workspace.recordSourceVisit({
        url: page.url,
        title: page.title,
        accessRestricted: page.accessRestricted,
        restrictionReason: page.restrictionReason,
      });
      if (summary) {
        bridge.broadcastState(summary, `Extracted content: ${page.title || page.url}`);
      }

      return toolOk(page as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'get_page_links',
    {
      title: 'Get Page Links',
      description:
        'Retrieve HTTP/HTTPS hyperlinks from the current or specified browser tab with text, URL, internal/external classification, and section heading context.',
      inputSchema: {
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Target tab ID. Defaults to the currently active tab.'),
        filterText: z
          .string()
          .optional()
          .describe('Filter links whose text, URL, or section matches this substring.'),
        internalOnly: z
          .boolean()
          .optional()
          .default(false)
          .describe('Only return links on the same host as the page.'),
        externalOnly: z
          .boolean()
          .optional()
          .default(false)
          .describe('Only return links pointing to external hosts.'),
        offset: z.number().int().min(0).optional().default(0),
        limit: z.number().int().min(1).max(500).optional().default(100),
      },
    },
    async ({
      tabId,
      filterText,
      internalOnly,
      externalOnly,
      offset,
      limit,
    }) => {
      if (internalOnly && externalOnly) {
        throw new Error('Cannot set both internalOnly and externalOnly to true.');
      }

      const linksResult = await bridge.callExtension<PageLinksResult>(
        'get_page_links',
        {
          ...(tabId !== undefined ? { tabId } : {}),
          ...(filterText ? { filterText } : {}),
          internalOnly,
          externalOnly,
          offset,
          limit,
        }
      );

      const summary = await workspace.recordSourceVisit({
        url: linksResult.url,
        title: linksResult.title,
        accessRestricted: linksResult.accessRestricted,
        restrictionReason: linksResult.restrictionReason,
      });
      if (summary) {
        bridge.broadcastState(summary, `Collected links from ${linksResult.url}`);
      }

      return toolOk(linksResult as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'extract_tables',
    {
      title: 'Extract Tables',
      description:
        'Extract HTML tables from a page while preserving column headers, rows, caption, and nearby section heading. Supports pagination for large tables.',
      inputSchema: {
        tabId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Target tab ID. Defaults to the currently active tab.'),
        tableIndex: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Extract only the table at this 0-based index.'),
        rowOffset: z
          .number()
          .int()
          .min(0)
          .optional()
          .default(0)
          .describe('Starting row offset within each returned table.'),
        maxRows: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .default(200)
          .describe('Maximum data rows to return per table.'),
      },
    },
    async ({ tabId, tableIndex, rowOffset, maxRows }) => {
      const tablesResult = await bridge.callExtension<PageTablesResult>(
        'extract_tables',
        {
          ...(tabId !== undefined ? { tabId } : {}),
          ...(tableIndex !== undefined ? { tableIndex } : {}),
          rowOffset,
          maxRows,
        }
      );

      const summary = await workspace.recordSourceVisit({
        url: tablesResult.url,
        title: tablesResult.title,
        accessRestricted: tablesResult.accessRestricted,
        restrictionReason: tablesResult.restrictionReason,
      });
      if (summary) {
        bridge.broadcastState(
          summary,
          `Extracted ${tablesResult.totalTables} table(s) from ${tablesResult.url}`
        );
      }

      return toolOk(tablesResult as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'save_finding',
    {
      title: 'Save Finding',
      description:
        'Save a piece of collected information into the active research session and update the Markdown research document. Automatically checks for duplicates without silently deleting distinct records.',
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe('Target session ID. Defaults to the active session.'),
        kind: z
          .enum(['fact', 'table', 'quote', 'statistic', 'entity', 'other'])
          .optional()
          .default('fact'),
        title: z.string().trim().min(1).max(300),
        content: z.string().trim().min(1),
        sourceUrl: z
          .string()
          .trim()
          .refine(
            isValidHttpOrHttpsUrl,
            'sourceUrl must be a valid http:// or https:// URL.'
          ),
        sourceTitle: z.string().optional(),
        tags: z.array(z.string()).optional(),
        notes: z.string().optional(),
        tableData: z
          .object({
            headers: z.array(z.string()),
            rows: z.array(z.array(z.string())),
          })
          .optional(),
        structuredData: z
          .union([
            z.record(z.unknown()),
            z.array(z.record(z.unknown())),
          ])
          .optional(),
        allowDuplicate: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            'Set true only if you intentionally want to store a duplicate copy from the exact same source URL.'
          ),
      },
    },
    async (args) => {
      const result = await workspace.saveFinding(args);
      bridge.broadcastState(
        result.sessionSummary,
        result.saved ? `Saved finding: ${args.title}` : 'Duplicate finding skipped'
      );
      return toolOk(result as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'discard_finding',
    {
      title: 'Discard Finding',
      description:
        'Record information examined and explicitly excluded from the dataset, with an optional explanation. Continuously updates the Markdown research document.',
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe('Target session ID. Defaults to the active session.'),
        summary: z
          .string()
          .trim()
          .min(1)
          .describe('Brief description of the discarded information.'),
        reason: z
          .string()
          .optional()
          .describe('Optional explanation of why it was discarded.'),
        sourceUrl: z
          .string()
          .trim()
          .refine(
            (val) => !val || isValidHttpOrHttpsUrl(val),
            'sourceUrl must be a valid http:// or https:// URL when provided.'
          )
          .optional(),
        sourceTitle: z.string().optional(),
        allowDuplicate: z.boolean().optional().default(false),
      },
    },
    async (args) => {
      const result = await workspace.discardFinding(args);
      bridge.broadcastState(
        result.sessionSummary,
        result.saved ? `Discarded item recorded` : 'Duplicate discard skipped'
      );
      return toolOk(result as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'get_research_log',
    {
      title: 'Get Research Log',
      description:
        'Retrieve the current continuously updated Markdown research document (Research Information, Collected Information, Discarded Information, and Sources).',
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe('Target session ID. Defaults to the active session.'),
      },
    },
    async ({ sessionId }) => {
      const log = await workspace.getResearchLog(sessionId);
      return toolOk(log as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'search_collected_data',
    {
      title: 'Search Collected Data',
      description:
        'Search information collected (and optionally discarded) during the research session by keyword, kind, tag, or source domain.',
      inputSchema: {
        sessionId: z.string().optional(),
        query: z.string().optional(),
        kind: z
          .enum(['fact', 'table', 'quote', 'statistic', 'entity', 'other'])
          .optional(),
        tag: z.string().optional(),
        sourceDomain: z.string().optional(),
        includeDiscarded: z.boolean().optional().default(false),
        limit: z.number().int().min(1).max(200).optional().default(50),
        offset: z.number().int().min(0).optional().default(0),
      },
    },
    async (args) => {
      const results = await workspace.searchCollectedData(args);
      return toolOk(results as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'export_dataset',
    {
      title: 'Export Dataset',
      description:
        'Export collected research records into JSON, JSONL, CSV, or Markdown while preserving original source URLs and metadata. Saves within the session export directory.',
      inputSchema: {
        sessionId: z.string().optional(),
        format: z.enum(['json', 'jsonl', 'csv', 'markdown']),
        includeDiscarded: z.boolean().optional().default(false),
        saveToWorkspace: z.boolean().optional().default(true),
        filename: z
          .string()
          .optional()
          .describe(
            'Optional filename (sanitized inside the session exports directory; path traversal is disallowed).'
          ),
      },
    },
    async (args) => {
      const exported = await workspace.exportDataset(args);
      return toolOk(exported as unknown as Record<string, unknown>);
    }
  );

  server.registerTool(
    'finish_research',
    {
      title: 'Finish Research Session',
      description:
        'Finalise the active or specified research session and return the final Markdown research document and summary counts.',
      inputSchema: {
        sessionId: z.string().optional(),
        summaryNote: z
          .string()
          .optional()
          .describe('Optional closing summary note to record in the research document.'),
      },
    },
    async (args) => {
      const finished = await workspace.finishSession(args);
      bridge.broadcastState(finished.summary, 'Research session finished');
      return toolOk(finished as unknown as Record<string, unknown>);
    }
  );

  return server;
}
