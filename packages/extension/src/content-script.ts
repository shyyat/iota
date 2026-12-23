import {
  extractPageContent,
  extractPageLinks,
  extractPageTables,
  type ExtractContentOptions,
  type ExtractLinksOptions,
  type ExtractTablesOptions,
} from './extractor.js';

type ContentRequest =
  | { type: 'ping' }
  | { type: 'extract_content'; options: ExtractContentOptions }
  | { type: 'extract_links'; options: ExtractLinksOptions }
  | { type: 'extract_tables'; options: ExtractTablesOptions };

const GUARD_FLAG = '__mcpBrowserResearchContentInstalled';

if (!(globalThis as Record<string, unknown>)[GUARD_FLAG]) {
  (globalThis as Record<string, unknown>)[GUARD_FLAG] = true;

  chrome.runtime.onMessage.addListener(
    (
      message: ContentRequest,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: unknown) => void
    ) => {
      try {
        if (message.type === 'ping') {
          sendResponse({ ok: true });
          return false;
        }
        if (message.type === 'extract_content') {
          sendResponse({
            ok: true,
            data: extractPageContent(document, message.options),
          });
          return false;
        }
        if (message.type === 'extract_links') {
          sendResponse({
            ok: true,
            data: extractPageLinks(document, message.options),
          });
          return false;
        }
        if (message.type === 'extract_tables') {
          sendResponse({
            ok: true,
            data: extractPageTables(document, message.options),
          });
          return false;
        }
      } catch (error) {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
      return false;
    }
  );
}
