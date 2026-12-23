# Security Policy

## Threat Model & Protections

Iota runs locally on the user's machine and connects a Chromium browser extension to an AI agent through a local Model Context Protocol (MCP) server.

1. **Loopback-Only Bridge (`127.0.0.1`)**
   - The WebSocket server binds strictly to `127.0.0.1` and verifies loopback socket addresses.
   - HTTP/HTTPS web `Origin` headers are rejected to prevent Cross-Site WebSocket Hijacking (CSWSH).
2. **Authenticated Connections**
   - All extension connections must authenticate with a 256-bit random token checked via `crypto.timingSafeEqual`.
   - Automatic token retrieval uses Chromium **Native Messaging**, which is restricted by extension ID (`allowed_origins`) rather than exposing tokens over unauthenticated HTTP.
3. **Confined Filesystem Access**
   - No arbitrary filesystem read/write MCP tools are exposed.
   - Dataset export filenames are sanitized and strictly confined to `<dataDir>/sessions/<sessionId>/exports/`.
4. **Browser & Website Boundaries**
   - Only `http://` and `https://` tabs and navigation targets are permitted (`file://`, `chrome://`, and `javascript:` are blocked).
   - Password and hidden inputs are excluded during DOM extraction; cookies and web storage are never read.
   - Login walls, paywalls, and CAPTCHA gates are surfaced via `accessRestricted: true` and are never bypassed.

## Reporting a Vulnerability

If you discover a security issue, please avoid disclosing it publicly in an issue until a fix is ready. Open a private security advisory on GitHub or contact the maintainers directly with reproduction steps.
