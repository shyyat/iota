#!/usr/bin/env node
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getDefaultConfigDir, loadOrCreateBridgeToken } from './auth.js';

const execFileAsync = promisify(execFile);
const HOST_NAME = 'com.mcp.browser_research';

async function findInstalledExtensionIds(extensionDistPath: string): Promise<string[]> {
  const normalizedTarget = path.resolve(extensionDistPath).toLowerCase();
  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const candidateUserDataDirs = [
    path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    path.join(localAppData, 'Google', 'Chrome', 'User Data'),
    path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
    path.join(localAppData, 'Chromium', 'User Data'),
  ];

  const ids = new Set<string>();

  for (const userDataDir of candidateUserDataDirs) {
    let entries: string[] = [];
    try {
      entries = await fs.readdir(userDataDir);
    } catch {
      continue;
    }

    const profileDirs = entries.filter(
      (name) => name === 'Default' || name.startsWith('Profile ')
    );

    for (const profile of profileDirs) {
      for (const prefsFile of ['Preferences', 'Secure Preferences']) {
        const prefsPath = path.join(userDataDir, profile, prefsFile);
        try {
          const raw = await fs.readFile(prefsPath, 'utf8');
          const prefs = JSON.parse(raw) as {
            extensions?: { settings?: Record<string, { path?: string }> };
          };
          const settings = prefs.extensions?.settings ?? {};
          for (const [extId, meta] of Object.entries(settings)) {
            if (
              meta?.path &&
              path.resolve(meta.path).toLowerCase() === normalizedTarget
            ) {
              ids.add(extId);
            }
          }
        } catch {
          // Ignore unreadable or missing Preferences
        }
      }
    }
  }

  return Array.from(ids);
}

async function main(): Promise<void> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const extensionDistPath = path.join(repoRoot, 'packages', 'extension', 'dist');
  const nativeHostScript = path.join(__dirname, 'native-host.js');

  const argIds = process.argv
    .slice(2)
    .filter((arg) => /^[a-p]{32}$/.test(arg.trim()))
    .map((arg) => arg.trim());

  const detectedIds = await findInstalledExtensionIds(extensionDistPath);
  const allIds = Array.from(new Set([...argIds, ...detectedIds]));

  if (allIds.length === 0) {
    throw new Error(
      `No unpacked extension ID found for ${extensionDistPath}. Load the unpacked extension in Brave/Chrome/Edge first, or pass the 32-char extension ID as an argument.`
    );
  }

  await loadOrCreateBridgeToken();

  const configDir = getDefaultConfigDir();
  const hostDir = path.join(configDir, 'native-host');
  await fs.mkdir(hostDir, { recursive: true });

  const launcherPath = path.join(hostDir, 'native-host.cmd');
  const manifestPath = path.join(hostDir, `${HOST_NAME}.json`);

  const launcherContent = `@echo off\r\n"${process.execPath}" "${nativeHostScript}"\r\n`;
  await fs.writeFile(launcherPath, launcherContent, 'utf8');

  const hostManifest = {
    name: HOST_NAME,
    description: 'Iota local bridge token provider',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: allIds.map((id) => `chrome-extension://${id}/`),
  };
  await fs.writeFile(
    manifestPath,
    JSON.stringify(hostManifest, null, 2) + '\n',
    'utf8'
  );

  if (process.platform === 'win32') {
    const regKeys = [
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
      `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${HOST_NAME}`,
      `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
      `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${HOST_NAME}`,
    ];
    for (const key of regKeys) {
      await execFileAsync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
    }
  }

  console.log(`Registered native messaging host: ${HOST_NAME}`);
  console.log(`Manifest : ${manifestPath}`);
  console.log(`Launcher : ${launcherPath}`);
  console.log(`Allowed extension IDs: ${allIds.join(', ')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
