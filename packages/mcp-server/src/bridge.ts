import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  BridgeClientMessage,
  BridgeMethod,
  BridgeServerMessage,
  ExportFormat,
  SessionSummary,
} from '@iota-research/shared';
import { timingSafeTokenMatch } from './auth.js';

export interface BridgeUiHandlers {
  getState: () => Promise<{
    session: SessionSummary | null;
    activity: string;
  }>;
  getResearchLog: (sessionId?: string) => Promise<{
    sessionSummary: SessionSummary;
    markdown: string;
  }>;
  exportDataset: (payload: {
    format: ExportFormat;
    sessionId?: string;
  }) => Promise<{
    filename: string;
    format: ExportFormat;
    content: string;
    savedPath: string | null;
    recordCount: number;
  }>;
}

export interface ExtensionBridgeOptions {
  port?: number;
  token: string;
  uiHandlers: BridgeUiHandlers;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  logger?: (message: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) {
    return false;
  }
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return true;
  }
  // Reject arbitrary web pages attempting Cross-Site WebSocket Hijacking.
  return (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('chromium-extension://') ||
    origin.startsWith('edge-extension://')
  );
}

export class ExtensionBridge {
  private readonly requestedPort: number;
  private readonly token: string;
  private readonly uiHandlers: BridgeUiHandlers;
  private readonly requestTimeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly logger: (message: string) => void;

  private wss: WebSocketServer | null = null;
  private activeSocket: WebSocket | null = null;
  private activeAuthenticated = false;
  private pendingRequests = new Map<string, PendingRequest>();
  private currentActivity = 'Idle';
  private actualPort = 0;

  constructor(options: ExtensionBridgeOptions) {
    this.requestedPort = options.port ?? 17392;
    this.token = options.token;
    this.uiHandlers = options.uiHandlers;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 25000;
    this.authTimeoutMs = options.authTimeoutMs ?? 5000;
    this.logger = options.logger ?? ((msg) => console.error(`[bridge] ${msg}`));
  }

  get port(): number {
    return this.actualPort;
  }

  get isConnected(): boolean {
    return (
      this.activeSocket !== null &&
      this.activeAuthenticated &&
      this.activeSocket.readyState === WebSocket.OPEN
    );
  }

  get activity(): string {
    return this.currentActivity;
  }

  async start(): Promise<number> {
    if (this.wss) {
      return this.actualPort;
    }

    await new Promise<void>((resolve, reject) => {
      const wss = new WebSocketServer({
        host: '127.0.0.1',
        port: this.requestedPort,
        verifyClient: (info, done) => {
          const remote = info.req.socket.remoteAddress;
          const origin = info.req.headers.origin;
          if (!isLoopbackAddress(remote)) {
            done(false, 403, 'Loopback connections only');
            return;
          }
          if (!isAllowedOrigin(origin)) {
            done(false, 403, 'Disallowed WebSocket origin');
            return;
          }
          done(true);
        },
      });

      wss.once('listening', () => {
        const addr = wss.address();
        this.actualPort =
          typeof addr === 'object' && addr !== null ? addr.port : this.requestedPort;
        this.wss = wss;
        resolve();
      });

      wss.once('error', (err) => {
        reject(err);
      });

      wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
        this.handleConnection(ws, req);
      });
    });

    this.logger(`Listening on ws://127.0.0.1:${this.actualPort}`);
    return this.actualPort;
  }

  async close(): Promise<void> {
    for (const [requestId, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Bridge server is shutting down.'));
      this.pendingRequests.delete(requestId);
    }

    if (this.activeSocket) {
      this.activeSocket.close(1001, 'Server shutting down');
      this.activeSocket = null;
      this.activeAuthenticated = false;
    }

    if (this.wss) {
      const wss = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
  }

  private send(ws: WebSocket, msg: BridgeServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private handleConnection(ws: WebSocket, _req: IncomingMessage): void {
    let authenticated = false;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        this.send(ws, {
          type: 'auth_error',
          message: 'Authentication timeout.',
        });
        ws.close(4001, 'Authentication timeout');
      }
    }, this.authTimeoutMs);

    ws.on('message', (raw) => {
      let msg: BridgeClientMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as BridgeClientMessage;
      } catch {
        this.send(ws, {
          type: 'auth_error',
          message: 'Invalid JSON message.',
        });
        return;
      }

      if (!authenticated) {
        if (
          msg.type !== 'auth' ||
          typeof msg.token !== 'string' ||
          !timingSafeTokenMatch(this.token, msg.token)
        ) {
          clearTimeout(authTimer);
          this.send(ws, {
            type: 'auth_error',
            message: 'Invalid bridge authentication token.',
          });
          ws.close(4003, 'Unauthorized');
          return;
        }

        clearTimeout(authTimer);
        authenticated = true;

        if (this.activeSocket && this.activeSocket !== ws) {
          this.activeSocket.close(4000, 'Replaced by newer extension connection');
        }
        this.activeSocket = ws;
        this.activeAuthenticated = true;

        this.send(ws, {
          type: 'auth_ok',
          serverVersion: '0.1.0',
        });

        void this.pushInitialState(ws);
        return;
      }

      void this.handleAuthenticatedMessage(ws, msg);
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (this.activeSocket === ws) {
        this.activeSocket = null;
        this.activeAuthenticated = false;
        this.rejectAllPending(
          new Error('Browser extension disconnected during request.')
        );
      }
    });

    ws.on('error', (err) => {
      this.logger(`Socket error: ${err.message}`);
    });
  }

  private async pushInitialState(ws: WebSocket): Promise<void> {
    try {
      const state = await this.uiHandlers.getState();
      if (ws === this.activeSocket && this.activeAuthenticated) {
        this.send(ws, {
          type: 'state_update',
          session: state.session,
          activity: this.currentActivity,
        });
      }
    } catch (error) {
      this.logger(`Failed to push initial state: ${(error as Error).message}`);
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pendingRequests.delete(id);
    }
  }

  private async handleAuthenticatedMessage(
    ws: WebSocket,
    msg: BridgeClientMessage
  ): Promise<void> {
    switch (msg.type) {
      case 'ping': {
        this.send(ws, { type: 'pong', ts: msg.ts });
        break;
      }

      case 'activity': {
        if (typeof msg.activity === 'string' && msg.activity.trim()) {
          this.currentActivity = msg.activity.trim();
        }
        break;
      }

      case 'response': {
        const pending = this.pendingRequests.get(msg.requestId);
        if (!pending) {
          return;
        }
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve(msg.data);
        } else {
          pending.reject(
            new Error(`${msg.error.code}: ${msg.error.message}`)
          );
        }
        break;
      }

      case 'ui_request': {
        await this.handleUiRequest(ws, msg);
        break;
      }

      case 'auth': {
        this.send(ws, { type: 'auth_ok', serverVersion: '0.1.0' });
        break;
      }
    }
  }

  private async handleUiRequest(
    ws: WebSocket,
    msg: Extract<BridgeClientMessage, { type: 'ui_request' }>
  ): Promise<void> {
    try {
      let data: unknown;
      if (msg.action === 'get_state') {
        data = await this.uiHandlers.getState();
      } else if (msg.action === 'get_research_log') {
        data = await this.uiHandlers.getResearchLog(msg.payload?.sessionId);
      } else if (msg.action === 'export_dataset') {
        const format = msg.payload?.format ?? 'json';
        data = await this.uiHandlers.exportDataset({
          format,
          sessionId: msg.payload?.sessionId,
        });
      } else {
        throw new Error(`Unsupported UI action: ${String(msg.action)}`);
      }
      this.send(ws, {
        type: 'ui_response',
        requestId: msg.requestId,
        ok: true,
        data,
      });
    } catch (error) {
      this.send(ws, {
        type: 'ui_response',
        requestId: msg.requestId,
        ok: false,
        error: {
          code: 'UI_REQUEST_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  async callExtension<T>(
    method: BridgeMethod,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const ws = this.activeSocket;
    if (!ws || !this.activeAuthenticated || ws.readyState !== WebSocket.OPEN) {
      throw new Error(
        `Browser extension is not connected to the local bridge (ws://127.0.0.1:${this.actualPort || this.requestedPort}). Open Chromium, ensure the Iota extension is loaded, and configure the bridge token.`
      );
    }

    const requestId = randomUUID();
    this.currentActivity = `Running ${method}`;

    const result = await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(
          new Error(
            `Timed out waiting for browser extension response to "${method}" after ${this.requestTimeoutMs}ms.`
          )
        );
      }, this.requestTimeoutMs);

      this.pendingRequests.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      this.send(ws, {
        type: 'request',
        requestId,
        method,
        params,
      });
    });

    this.currentActivity = 'Idle';
    return result;
  }

  broadcastState(session: SessionSummary | null, activity?: string): void {
    if (activity) {
      this.currentActivity = activity;
    }
    if (!this.isConnected || !this.activeSocket) {
      return;
    }
    this.send(this.activeSocket, {
      type: 'state_update',
      session,
      activity: this.currentActivity,
    });
  }
}
