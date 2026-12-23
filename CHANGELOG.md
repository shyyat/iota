# Changelog

All notable changes to **Iota** are documented in this file.

## [0.1.0] - 2026-12-23

### Added
- **Iota Chromium Manifest V3 Extension** (`@iota-research/extension`):
  - Paginated readable text extraction, heading hierarchy, metadata, link filtering/classification, and header-preserving table extraction.
  - Conservative detection of login walls, paywalls, and CAPTCHA gates without bypasses; ignores password and hidden credential inputs.
  - Automatic bridge token provisioning via Chromium Native Messaging (`com.mcp.browser_research`).
  - Resilient MV3 service worker lifecycle with `chrome.alarms` keepalive and exponential-backoff WebSocket reconnection.
  - Minimal popup UI with connection status, active session summary, collected/discarded/source counters, inline `research-log.md` viewer, and JSON/JSONL/CSV/Markdown exports.
- **Iota Local MCP Server** (`@iota-research/mcp-server`):
  - Official `@modelcontextprotocol/sdk` stdio server exposing 12 Zod-validated MCP tools (`start_research`, `get_browser_tabs`, `navigate_browser`, `get_page_content`, `get_page_links`, `extract_tables`, `save_finding`, `discard_finding`, `get_research_log`, `search_collected_data`, `export_dataset`, `finish_research`).
  - Loopback-only (`127.0.0.1`) WebSocket bridge with CSWSH origin filtering and timing-safe shared token verification.
- **Iota Research Workspace** (`@iota-research/workspace`):
  - Atomic JSON persistence with serialized write locks.
  - Continuously updated Markdown research document (`research-log.md`).
  - Duplicate detection across exact-source and cross-source matches without silently deleting distinct records.
  - JSON, JSONL, RFC 4180 CSV, and Markdown dataset exporters.
