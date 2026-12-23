import {
  isHttpUrl,
  type BridgeClientMessage,
  type BridgeMethod,
  type BridgeServerMessage,
  type BridgeUiAction,
  type BrowserTabInfo,
  type ExportFormat,
  type ExtensionStatusSnapshot,
} from '@iota-research/shared';

const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:17392';
const KEEPALIVE_ALARM = 'mcp-research-keepalive';
const NATIVE_HOST_NAME = 'com.mcp.browser_research';

interface StoredConfig {
  bridgeUrl: string;
  bridgeToken: string;
}

interface PendingUiRequest {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let socket: WebSocket | null = null;
let authenticated = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectDelayMs = 1000;
let connecting = false;

const pendingUiRequests = new Map<string, PendingUiRequest>();

let snapshot: ExtensionStatusSnapshot = {
  connected: false,
  activity: 'Idle',
  session: null,
};

async function fetchConfigFromNativeHost(): Promise<StoredConfig | null> {
  try {
    const response = (await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, {
      action: 'get_bridge_config',
    })) as {
      ok?: boolean;
      bridgeUrl?: string;
      bridgeToken?: string;
    } | undefined;

    if (response?.ok && response.bridgeToken?.trim()) {
      const config: StoredConfig = {
        bridgeUrl: response.bridgeUrl?.trim() || DEFAULT_BRIDGE_URL,
        bridgeToken: response.bridgeToken.trim(),
      };
      await chrome.storage.local.set(config);
      return config;
    }
  } catch {
    // Native messaging host not registered or unavailable.
  }
  return null;
}

async function loadConfig(allowNativeFallback = true): Promise<StoredConfig> {
  const result = await chrome.storage.local.get(['bridgeUrl', 'bridgeToken']);
  const stored: StoredConfig = {
    bridgeUrl:
      typeof result.bridgeUrl === 'string' && result.bridgeUrl.trim()
        ? result.bridgeUrl.trim()
        : DEFAULT_BRIDGE_URL,
    bridgeToken:
      typeof result.bridgeToken === 'string' ? result.bridgeToken.trim() : '',
  };

  if (!stored.bridgeToken && allowNativeFallback) {
    const nativeConfig = await fetchConfigFromNativeHost();
    if (nativeConfig) {
      return nativeConfig;
    }
  }

  return stored;
}

async function saveSnapshot(patch: Partial<ExtensionStatusSnapshot>): Promise<void> {
  snapshot = { ...snapshot, ...patch };
  await chrome.storage.local.set({ snapshot });
}

function sendBridge(msg: BridgeClientMessage): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(msg));
  }
}

function clearTimers(): void {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) {
    return;
  }
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(30000, reconnectDelayMs * 2);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectBridge();
  }, delay);
}

function validateLocalBridgeUrl(raw: string): string {
  const parsed = new URL(raw);
  const isLocalHost =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if ((parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') || !isLocalHost) {
    throw new Error(
      'Only local WebSocket URLs (ws://127.0.0.1:<port>) are permitted.'
    );
  }
  return parsed.toString();
}

async function connectBridge(force = false): Promise<void> {
  if (connecting) {
    return;
  }
  if (
    !force &&
    socket &&
    (socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  const config = await loadConfig(true);
  if (!config.bridgeToken) {
    await saveSnapshot({
      connected: false,
      lastError:
        'Bridge token not configured. Run "npm run install-native-host" or paste token below.',
    });
    return;
  }

  let safeUrl: string;
  try {
    safeUrl = validateLocalBridgeUrl(config.bridgeUrl);
  } catch (error) {
    await saveSnapshot({
      connected: false,
      lastError: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  if (force && socket) {
    socket.close(1000, 'Reconnecting');
    socket = null;
  }

  clearTimers();
  connecting = true;
  authenticated = false;

  try {
    const ws = new WebSocket(safeUrl);
    socket = ws;

    ws.addEventListener('open', () => {
      connecting = false;
      sendBridge({
        type: 'auth',
        token: config.bridgeToken,
        extensionVersion: chrome.runtime.getManifest().version,
      });
    });

    ws.addEventListener('message', (event) => {
      void handleServerMessage(String(event.data));
    });

    ws.addEventListener('close', async (event) => {
      connecting = false;
      const wasAuth = authenticated;
      authenticated = false;
      clearTimers();
      if (socket === ws) {
        socket = null;
      }

      for (const [id, pending] of pendingUiRequests.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Disconnected from MCP server bridge.'));
        pendingUiRequests.delete(id);
      }

      await saveSnapshot({
        connected: false,
        lastError:
          event.code === 4003
            ? 'Authentication rejected by MCP server. Check your bridge token.'
            : wasAuth
              ? 'Disconnected from MCP server. Waiting to reconnect...'
              : 'Unable to reach local MCP server. Ensure an MCP client has started it.',
      });

      if (event.code === 4003) {
        const refreshed = await fetchConfigFromNativeHost();
        if (refreshed && refreshed.bridgeToken !== config.bridgeToken) {
          scheduleReconnect();
          return;
        }
      } else {
        scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      connecting = false;
    });
  } catch (error) {
    connecting = false;
    await saveSnapshot({
      connected: false,
      lastError: error instanceof Error ? error.message : String(error),
    });
    scheduleReconnect();
  }
}

async function handleServerMessage(raw: string): Promise<void> {
  let msg: BridgeServerMessage;
  try {
    msg = JSON.parse(raw) as BridgeServerMessage;
  } catch {
    return;
  }

  if (msg.type === 'auth_ok') {
    authenticated = true;
    reconnectDelayMs = 1000;
    await saveSnapshot({
      connected: true,
      lastError: undefined,
    });
    if (pingTimer) {
      clearInterval(pingTimer);
    }
    pingTimer = setInterval(() => {
      sendBridge({ type: 'ping', ts: Date.now() });
    }, 20000);
    return;
  }

  if (msg.type === 'auth_error') {
    authenticated = false;
    await saveSnapshot({
      connected: false,
      lastError: msg.message,
    });
    return;
  }

  if (msg.type === 'state_update') {
    await saveSnapshot({
      session: msg.session,
      ...(msg.activity ? { activity: msg.activity } : {}),
    });
    return;
  }

  if (msg.type === 'ui_response') {
    const pending = pendingUiRequests.get(msg.requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingUiRequests.delete(msg.requestId);
    if (msg.ok) {
      pending.resolve(msg.data);
    } else {
      pending.reject(new Error(msg.error.message));
    }
    return;
  }

  if (msg.type === 'request') {
    await handleBridgeRequest(msg.requestId, msg.method, msg.params);
  }
}

async function resolveTargetTab(tabId?: number): Promise<chrome.tabs.Tab> {
  if (typeof tabId === 'number') {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || tab.id === undefined) {
      throw new Error(`Tab ${tabId} was not found.`);
    }
    return tab;
  }

  const [activeTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  if (!activeTab || activeTab.id === undefined) {
    throw new Error('No active browser tab found.');
  }
  return activeTab;
}

function assertAccessibleTab(tab: chrome.tabs.Tab): asserts tab is chrome.tabs.Tab & { id: number; url: string } {
  if (tab.id === undefined) {
    throw new Error('Tab has no numeric ID.');
  }
  if (!tab.url || !isHttpUrl(tab.url)) {
    throw new Error(
      `Tab ${tab.id} (${tab.url ?? 'unknown URL'}) is not an accessible http:// or https:// page.`
    );
  }
}

async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const pong = (await chrome.tabs.sendMessage(tabId, { type: 'ping' })) as {
      ok?: boolean;
    } | undefined;
    if (pong?.ok) {
      return;
    }
  } catch {
    // Content script not yet injected on this tab.
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content-script.js'],
  });
}

async function callTabExtractor<T>(
  tabId: number,
  payload: Record<string, unknown>
): Promise<T> {
  await ensureContentScript(tabId);
  const response = (await chrome.tabs.sendMessage(tabId, payload)) as
    | { ok: true; data: T }
    | { ok: false; error: string }
    | undefined;

  if (!response) {
    throw new Error(`No response from content script on tab ${tabId}.`);
  }
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.data;
}

async function waitForTabLoad(tabId: number, timeoutMs = 20000): Promise<chrome.tabs.Tab> {
  const current = await chrome.tabs.get(tabId);
  if (current.status === 'complete' && current.url && isHttpUrl(current.url)) {
    return current;
  }

  return new Promise<chrome.tabs.Tab>((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error(`Timed out waiting for tab ${tabId} to finish loading.`));
    }, timeoutMs);

    const listener = (
      updatedTabId: number,
      changeInfo: { status?: string },
      tab: chrome.tabs.Tab
    ) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function handleBridgeRequest(
  requestId: string,
  method: BridgeMethod,
  params: Record<string, unknown>
): Promise<void> {
  try {
    await saveSnapshot({ activity: `Executing ${method}` });
    sendBridge({ type: 'activity', activity: `Executing ${method}` });

    let data: unknown;

    if (method === 'get_tabs') {
      const allTabs = await chrome.tabs.query({});
      const tabs: BrowserTabInfo[] = allTabs
        .filter((t): t is chrome.tabs.Tab & { id: number } => t.id !== undefined)
        .map((t) => ({
          id: t.id,
          windowId: t.windowId,
          title: t.title ?? '',
          url: t.url ?? '',
          active: Boolean(t.active),
          status: t.status,
          accessible: Boolean(t.url && isHttpUrl(t.url)),
        }));
      data = { tabs };
    } else if (method === 'navigate') {
      const url = typeof params.url === 'string' ? params.url.trim() : '';
      if (!isHttpUrl(url)) {
        throw new Error('Only http:// and https:// URLs are allowed.');
      }
      const createNewTab = Boolean(params.createNewTab);
      const waitForLoad = params.waitForLoad !== false;

      let tab: chrome.tabs.Tab | undefined;
      if (createNewTab) {
        tab = await chrome.tabs.create({ url, active: true });
      } else if (typeof params.tabId === 'number') {
        tab = await chrome.tabs.update(params.tabId, { url, active: true });
      } else {
        const [activeTab] = await chrome.tabs.query({
          active: true,
          lastFocusedWindow: true,
        });
        if (activeTab?.id !== undefined) {
          tab = await chrome.tabs.update(activeTab.id, { url, active: true });
        } else {
          tab = await chrome.tabs.create({ url, active: true });
        }
      }

      if (!tab || tab.id === undefined) {
        throw new Error('Browser did not return a tab ID after navigation.');
      }
      if (waitForLoad) {
        tab = await waitForTabLoad(tab.id);
      }

      data = {
        tabId: tab.id,
        url: tab.url ?? url,
        title: tab.title ?? '',
        status: tab.status ?? 'loading',
      };
    } else if (method === 'get_page_content') {
      const tab = await resolveTargetTab(
        typeof params.tabId === 'number' ? params.tabId : undefined
      );
      assertAccessibleTab(tab);
      data = await callTabExtractor(tab.id, {
        type: 'extract_content',
        options: {
          tabId: tab.id,
          offset: typeof params.offset === 'number' ? params.offset : 0,
          maxChars: typeof params.maxChars === 'number' ? params.maxChars : 20000,
        },
      });
    } else if (method === 'get_page_links') {
      const tab = await resolveTargetTab(
        typeof params.tabId === 'number' ? params.tabId : undefined
      );
      assertAccessibleTab(tab);
      data = await callTabExtractor(tab.id, {
        type: 'extract_links',
        options: {
          tabId: tab.id,
          filterText:
            typeof params.filterText === 'string' ? params.filterText : undefined,
          internalOnly: Boolean(params.internalOnly),
          externalOnly: Boolean(params.externalOnly),
          offset: typeof params.offset === 'number' ? params.offset : 0,
          limit: typeof params.limit === 'number' ? params.limit : 100,
        },
      });
    } else if (method === 'extract_tables') {
      const tab = await resolveTargetTab(
        typeof params.tabId === 'number' ? params.tabId : undefined
      );
      assertAccessibleTab(tab);
      data = await callTabExtractor(tab.id, {
        type: 'extract_tables',
        options: {
          tabId: tab.id,
          tableIndex:
            typeof params.tableIndex === 'number' ? params.tableIndex : undefined,
          rowOffset: typeof params.rowOffset === 'number' ? params.rowOffset : 0,
          maxRows: typeof params.maxRows === 'number' ? params.maxRows : 200,
        },
      });
    } else {
      throw new Error(`Unsupported bridge method: ${String(method)}`);
    }

    sendBridge({
      type: 'response',
      requestId,
      ok: true,
      data,
    });
    await saveSnapshot({ activity: 'Idle' });
  } catch (error) {
    sendBridge({
      type: 'response',
      requestId,
      ok: false,
      error: {
        code: 'EXTENSION_EXECUTION_ERROR',
        message: error instanceof Error ? error.message : String(error),
      },
    });
    await saveSnapshot({ activity: 'Idle' });
  }
}

function sendUiRequest(
  action: BridgeUiAction,
  payload?: { format?: ExportFormat; sessionId?: string }
): Promise<unknown> {
  if (!socket || !authenticated || socket.readyState !== WebSocket.OPEN) {
    return Promise.reject(
      new Error('Not connected to the local MCP server bridge.')
    );
  }

  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingUiRequests.delete(requestId);
      reject(new Error(`Timed out waiting for MCP server response to ${action}.`));
    }, 10000);

    pendingUiRequests.set(requestId, { resolve, reject, timer });
    sendBridge({
      type: 'ui_request',
      requestId,
      action,
      payload,
    });
  });
}

chrome.runtime.onMessage.addListener(
  (
    message: {
      target?: string;
      type: string;
      bridgeUrl?: string;
      bridgeToken?: string;
      format?: ExportFormat;
    },
    _sender,
    sendResponse
  ) => {
    if (message.target !== 'background') {
      return false;
    }

    void (async () => {
      try {
        if (message.type === 'get_snapshot') {
          const stored = await chrome.storage.local.get([
            'snapshot',
            'bridgeUrl',
            'bridgeToken',
          ]);
          const currentSnapshot: ExtensionStatusSnapshot = stored.snapshot ?? snapshot;
          if (authenticated) {
            try {
              const live = (await sendUiRequest('get_state')) as {
                session: ExtensionStatusSnapshot['session'];
                activity: string;
              };
              await saveSnapshot({
                connected: true,
                session: live.session,
                activity: live.activity,
              });
            } catch {
              // Keep cached snapshot if live poll fails.
            }
          } else {
            void connectBridge();
          }
          sendResponse({
            ok: true,
            snapshot: { ...currentSnapshot, ...snapshot, connected: authenticated },
            config: {
              bridgeUrl: stored.bridgeUrl ?? DEFAULT_BRIDGE_URL,
              bridgeToken: stored.bridgeToken ?? '',
            },
          });
          return;
        }

        if (message.type === 'save_config') {
          const bridgeUrl = message.bridgeUrl?.trim() || DEFAULT_BRIDGE_URL;
          const bridgeToken = message.bridgeToken?.trim() || '';
          validateLocalBridgeUrl(bridgeUrl);
          await chrome.storage.local.set({ bridgeUrl, bridgeToken });
          reconnectDelayMs = 1000;
          await connectBridge(true);
          sendResponse({ ok: true });
          return;
        }

        if (message.type === 'reconnect') {
          reconnectDelayMs = 1000;
          await fetchConfigFromNativeHost();
          await connectBridge(true);
          sendResponse({ ok: true });
          return;
        }

        if (message.type === 'get_research_log') {
          const data = await sendUiRequest('get_research_log');
          sendResponse({ ok: true, data });
          return;
        }

        if (message.type === 'export_dataset') {
          const data = await sendUiRequest('export_dataset', {
            format: message.format ?? 'json',
          });
          sendResponse({ ok: true, data });
          return;
        }

        sendResponse({ ok: false, error: `Unknown popup action: ${message.type}` });
      } catch (error) {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return true;
  }
);

function ensureKeepaliveAlarm(): void {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    void connectBridge();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  void connectBridge();
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  void connectBridge();
});

ensureKeepaliveAlarm();
void connectBridge();
