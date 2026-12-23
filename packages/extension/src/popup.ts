import type { ExportFormat, ExtensionStatusSnapshot } from '@iota-research/shared';

interface SnapshotResponse {
  ok: boolean;
  snapshot?: ExtensionStatusSnapshot;
  config?: { bridgeUrl: string; bridgeToken: string };
  error?: string;
}

const connBadge = document.getElementById('connBadge') as HTMLSpanElement;
const errorBanner = document.getElementById('errorBanner') as HTMLDivElement;
const infoBanner = document.getElementById('infoBanner') as HTMLDivElement;
const sessionEmpty = document.getElementById('sessionEmpty') as HTMLDivElement;
const sessionDetails = document.getElementById('sessionDetails') as HTMLDivElement;
const sessionTopic = document.getElementById('sessionTopic') as HTMLElement;
const sessionId = document.getElementById('sessionId') as HTMLElement;
const sessionStatus = document.getElementById('sessionStatus') as HTMLElement;
const collectedCount = document.getElementById('collectedCount') as HTMLElement;
const discardedCount = document.getElementById('discardedCount') as HTMLElement;
const sourceCount = document.getElementById('sourceCount') as HTMLElement;
const activityText = document.getElementById('activityText') as HTMLElement;

const viewDocBtn = document.getElementById('viewDocBtn') as HTMLButtonElement;
const refreshBtn = document.getElementById('refreshBtn') as HTMLButtonElement;
const docPanel = document.getElementById('docPanel') as HTMLDivElement;
const docContent = document.getElementById('docContent') as HTMLPreElement;
const copyDocBtn = document.getElementById('copyDocBtn') as HTMLButtonElement;

const configForm = document.getElementById('configForm') as HTMLFormElement;
const bridgeUrlInput = document.getElementById('bridgeUrlInput') as HTMLInputElement;
const bridgeTokenInput = document.getElementById('bridgeTokenInput') as HTMLInputElement;
const reconnectBtn = document.getElementById('reconnectBtn') as HTMLButtonElement;

function showError(message: string | undefined): void {
  if (!message) {
    errorBanner.classList.add('hidden');
    errorBanner.textContent = '';
    return;
  }
  errorBanner.textContent = message;
  errorBanner.classList.remove('hidden');
}

function showInfo(message: string | undefined): void {
  if (!message) {
    infoBanner.classList.add('hidden');
    infoBanner.textContent = '';
    return;
  }
  infoBanner.textContent = message;
  infoBanner.classList.remove('hidden');
}

function sendBg<T>(payload: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage({ target: 'background', ...payload }) as Promise<T>;
}

function renderSnapshot(snap: ExtensionStatusSnapshot): void {
  connBadge.textContent = snap.connected ? 'Connected' : 'Disconnected';
  connBadge.className = `badge ${snap.connected ? 'badge-connected' : 'badge-disconnected'}`;
  activityText.textContent = snap.activity || 'Idle';
  showError(snap.lastError);

  if (!snap.session) {
    sessionEmpty.classList.remove('hidden');
    sessionDetails.classList.add('hidden');
  } else {
    sessionEmpty.classList.add('hidden');
    sessionDetails.classList.remove('hidden');
    sessionTopic.textContent = snap.session.topic;
    sessionId.textContent = snap.session.id;
    sessionStatus.textContent = snap.session.status;
    collectedCount.textContent = String(snap.session.collectedCount);
    discardedCount.textContent = String(snap.session.discardedCount);
    sourceCount.textContent = String(snap.session.sourceCount);
  }
}

async function refreshState(populateInputs = false): Promise<void> {
  const res = await sendBg<SnapshotResponse>({ type: 'get_snapshot' });
  if (!res.ok) {
    showError(res.error ?? 'Failed to fetch extension state.');
    return;
  }
  if (res.snapshot) {
    renderSnapshot(res.snapshot);
  }
  if (populateInputs && res.config) {
    bridgeUrlInput.value = res.config.bridgeUrl;
    bridgeTokenInput.value = res.config.bridgeToken;
  }
}

viewDocBtn.addEventListener('click', async () => {
  if (!docPanel.classList.contains('hidden')) {
    docPanel.classList.add('hidden');
    viewDocBtn.textContent = 'View Research Document';
    return;
  }
  showInfo(undefined);
  const res = await sendBg<{
    ok: boolean;
    data?: { markdown: string };
    error?: string;
  }>({ type: 'get_research_log' });
  if (!res.ok || !res.data) {
    showError(res.error ?? 'Unable to load research document.');
    return;
  }
  docContent.textContent = res.data.markdown;
  docPanel.classList.remove('hidden');
  viewDocBtn.textContent = 'Hide Research Document';
});

copyDocBtn.addEventListener('click', async () => {
  if (!docContent.textContent) {
    return;
  }
  await navigator.clipboard.writeText(docContent.textContent);
  showInfo('Copied research document Markdown to clipboard.');
});

refreshBtn.addEventListener('click', () => {
  showInfo(undefined);
  void refreshState(false);
});

document.querySelectorAll<HTMLButtonElement>('button[data-export]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const format = btn.dataset.export as ExportFormat;
    showInfo(undefined);
    const res = await sendBg<{
      ok: boolean;
      data?: { filename: string; content: string; recordCount: number; savedPath: string | null };
      error?: string;
    }>({ type: 'export_dataset', format });

    if (!res.ok || !res.data) {
      showError(res.error ?? `Failed to export ${format.toUpperCase()}.`);
      return;
    }

    const blob = new Blob([res.data.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = res.data.filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showInfo(`Exported ${res.data.recordCount} record(s) to ${res.data.filename}.`);
  });
});

configForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  showInfo(undefined);
  const res = await sendBg<{ ok: boolean; error?: string }>({
    type: 'save_config',
    bridgeUrl: bridgeUrlInput.value,
    bridgeToken: bridgeTokenInput.value,
  });
  if (!res.ok) {
    showError(res.error ?? 'Failed to save configuration.');
    return;
  }
  setTimeout(() => void refreshState(false), 350);
});

reconnectBtn.addEventListener('click', async () => {
  showInfo(undefined);
  await sendBg({ type: 'reconnect' });
  setTimeout(() => void refreshState(true), 450);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.snapshot?.newValue) {
    renderSnapshot(changes.snapshot.newValue as ExtensionStatusSnapshot);
  }
});

void refreshState(true);
