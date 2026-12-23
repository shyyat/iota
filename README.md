# Iota

**Turn AI browser research into structured, persistent, exportable datasets.**

Iota is an open-source Chromium Manifest V3 extension and local Model Context Protocol (MCP) research workspace. It enables AI agents (Antigravity, Claude Code, and any stdio MCP client) to inspect open tabs, extract readable content, links, and tables, record keep/discard decisions with sources, maintain a live Markdown research document, and export clean datasets in JSON, JSONL, CSV, and Markdown.

---

## Why Iota?

- **Built for large-scale research & dataset collection**, not one-off page summaries.
- **Continuous Markdown Research Document (`research-log.md`)**: Every session tracks **Research Information**, **Collected Information**, **Discarded Information** (with reasons), and **Sources**—with zero arbitrary scoring or opaque rankings.
- **Structured Extraction**: Preserves table headers/rows/captions, heading hierarchies, metadata, link classifications, and paginated long-page text.
- **Duplicate-Aware**: Detects identical `(content, source)` pairs automatically while preserving identical content found on distinct source URLs with cross-references.
- **Zero-Friction Local Auth**: Automatically provisions its WebSocket auth token to Chromium via **Native Messaging**, with loopback-only binding and origin validation.

---

## Architecture

```text
+--------------------+     stdio (MCP)     +-------------------------+
|   AI MCP Client    | <-----------------> |   Iota MCP Server       |
| (Antigravity / CC) |                     | (@iota-research/        |
+--------------------+                     |  mcp-server)            |
                                           +-----------+-------------+
                                                       |
                     Authenticated Localhost WebSocket | 127.0.0.1:17392
                                                       v
+--------------------+    Native Messaging +-------------------------+
|  Local Workspace   |   (auto auth token) |  Iota Chromium MV3      |
|  research-log.md   |                     |  Extension              |
|  JSON/JSONL/CSV/MD |                     |  (Tabs, DOM, Tables)    |
+--------------------+                     +-------------------------+
```

### Packages

| Package | Description |
| --- | --- |
| [`@iota-research/shared`](packages/shared) | Shared TypeScript types, WebSocket protocol, pure SHA-256, URL/CSV utilities |
| [`@iota-research/workspace`](packages/workspace) | Persistent session store, atomic writes, `research-log.md` renderer, search, exporters |
| [`@iota-research/mcp-server`](packages/mcp-server) | Official MCP SDK stdio server, WebSocket bridge, and Native Messaging host |
| [`@iota-research/extension`](packages/extension) | Chromium MV3 extension (`background.js`, `content-script.js`, `popup.html`) |

---

## Quick Start

### 1. Install & Build

Requires **Node.js >= 20.0.0**.

```bash
npm install
npm run build
```

### 2. Load the Chromium Extension

1. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `packages/extension/dist`.
4. Register the local Native Messaging host so Iota fetches its auth token automatically:
   ```bash
   npm run setup
   ```
   *(Or inspect the token manually anytime with `npm run token`.)*
5. Click **Reload** on the **Iota** extension card if it was already open.

### 3. Configure Your MCP Client

Add Iota to your MCP client configuration (`~/.gemini/config/mcp_config.json`, `~/.claude.json`, or equivalent):

```json
{
  "mcpServers": {
    "iota": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/iota/packages/mcp-server/dist/index.js"
      ],
      "env": {
        "BRIDGE_PORT": "17392"
      }
    }
  }
}
```

Optional environment variables:
- `BRIDGE_PORT`: WebSocket port on `127.0.0.1` (default `17392`).
- `MCP_RESEARCH_TOKEN`: Override the auto-generated bridge token.
- `RESEARCH_DATA_DIR`: Custom directory for persistent sessions & exports (default `~/.iota-research/data`).
- `RESEARCH_CONFIG_DIR`: Custom directory for config & token storage (default `~/.iota-research`).

---

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `start_research` | Start a persistent research session with a topic and instructions |
| `get_browser_tabs` | List open browser tabs and whether each is an accessible HTTP/HTTPS page |
| `navigate_browser` | Navigate a tab (or open a new tab) to an HTTP/HTTPS URL |
| `get_page_content` | Extract title, URL, headings, metadata, and paginated readable text |
| `get_page_links` | Extract filtered/paginated links with internal/external classification |
| `extract_tables` | Extract HTML tables preserving headers, rows, captions, and nearby headings |
| `save_finding` | Save collected information with duplicate detection and source attribution |
| `discard_finding` | Record excluded information with an optional reason |
| `get_research_log` | Retrieve the continuously updated `research-log.md` document |
| `search_collected_data` | Search collected/discarded records by keyword, kind, tag, or source domain |
| `export_dataset` | Export collected records as `json`, `jsonl`, `csv`, or `markdown` |
| `finish_research` | Finalise the research session and return the closing document |

---

## Development, Testing & Packaging

```bash
# Typecheck all packages
npm run typecheck

# Run all unit & integration tests
npm test

# Run the end-to-end scripted demonstration
npm run demo

# Package the Chromium extension into dist-release/iota-extension-v0.1.0.zip
npm run package:extension
```

---

## Security & Privacy

See [SECURITY.md](SECURITY.md) for the full threat model. In brief:
- Localhost-only WebSocket (`127.0.0.1`) with HTTP/HTTPS origin rejection and timing-safe token auth.
- Exports strictly confined inside `<dataDir>/sessions/<sessionId>/exports/`.
- Respects access boundaries: flags login walls, paywalls, and CAPTCHAs instead of bypassing them, and ignores password/hidden inputs.

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT License](LICENSE).
