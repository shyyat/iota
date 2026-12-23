import { randomBytes, timingSafeEqual } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function getDefaultConfigDir(): string {
  if (process.env.RESEARCH_CONFIG_DIR && process.env.RESEARCH_CONFIG_DIR.trim()) {
    return path.resolve(process.env.RESEARCH_CONFIG_DIR.trim());
  }
  const iotaDir = path.join(os.homedir(), '.iota-research');
  const legacyDir = path.join(os.homedir(), '.mcp-browser-research');
  if (!fsSync.existsSync(iotaDir) && fsSync.existsSync(legacyDir)) {
    return legacyDir;
  }
  return iotaDir;
}

export async function loadOrCreateBridgeToken(
  configDir = getDefaultConfigDir()
): Promise<{ token: string; tokenPath: string | null; source: 'env' | 'file' | 'generated' }> {
  const envToken = process.env.MCP_RESEARCH_TOKEN?.trim();
  if (envToken) {
    return { token: envToken, tokenPath: null, source: 'env' };
  }

  const tokenPath = path.join(configDir, 'bridge-token');
  try {
    const existing = (await fs.readFile(tokenPath, 'utf8')).trim();
    if (existing.length >= 16) {
      return { token: existing, tokenPath, source: 'file' };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  await fs.mkdir(configDir, { recursive: true });
  const generated = randomBytes(32).toString('hex');
  await fs.writeFile(tokenPath, generated + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  return { token: generated, tokenPath, source: 'generated' };
}

export function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
