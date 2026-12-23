import type { ExportFormat, SessionSummary } from './types.js';

export type BridgeMethod =
  | 'get_tabs'
  | 'get_page_content'
  | 'get_page_links'
  | 'navigate'
  | 'extract_tables';

export type BridgeUiAction =
  | 'get_state'
  | 'get_research_log'
  | 'export_dataset';

export type BridgeClientMessage =
  | {
      type: 'auth';
      token: string;
      extensionVersion?: string;
    }
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'activity';
      activity: string;
    }
  | {
      type: 'response';
      requestId: string;
      ok: true;
      data: unknown;
    }
  | {
      type: 'response';
      requestId: string;
      ok: false;
      error: {
        code: string;
        message: string;
      };
    }
  | {
      type: 'ui_request';
      requestId: string;
      action: BridgeUiAction;
      payload?: {
        format?: ExportFormat;
        sessionId?: string;
      };
    };

export type BridgeServerMessage =
  | {
      type: 'auth_ok';
      serverVersion: string;
    }
  | {
      type: 'auth_error';
      message: string;
    }
  | {
      type: 'pong';
      ts: number;
    }
  | {
      type: 'request';
      requestId: string;
      method: BridgeMethod;
      params: Record<string, unknown>;
    }
  | {
      type: 'state_update';
      session: SessionSummary | null;
      activity?: string;
    }
  | {
      type: 'ui_response';
      requestId: string;
      ok: true;
      data: unknown;
    }
  | {
      type: 'ui_response';
      requestId: string;
      ok: false;
      error: {
        code: string;
        message: string;
      };
    };
