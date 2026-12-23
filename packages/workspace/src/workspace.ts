import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeTextForHash,
  normalizeUrl,
  sha256Hex,
  type CollectedRecord,
  type DiscardedRecord,
  type ExportFormat,
  type FindingKind,
  type ResearchSession,
  type SessionDataset,
  type SessionSummary,
  type SourceRecord,
} from '@iota-research/shared';
import {
  formatDatasetExport,
  sanitizeExportFilename,
} from './exporters.js';
import { renderResearchDocument } from './markdown.js';

interface WorkspaceIndex {
  activeSessionId: string | null;
  sessions: SessionSummary[];
}

export interface StartSessionInput {
  topic: string;
  instructions: string;
}

export interface SaveFindingInput {
  sessionId?: string;
  kind?: FindingKind;
  title: string;
  content: string;
  sourceUrl: string;
  sourceTitle?: string;
  tags?: string[];
  notes?: string;
  tableData?: {
    headers: string[];
    rows: string[][];
  };
  structuredData?: Record<string, unknown> | Array<Record<string, unknown>>;
  allowDuplicate?: boolean;
}

export interface SaveFindingResult {
  saved: boolean;
  duplicate: boolean;
  existingRecord?: CollectedRecord;
  record?: CollectedRecord;
  contentMatches: CollectedRecord[];
  message: string;
  sessionSummary: SessionSummary;
}

export interface DiscardFindingInput {
  sessionId?: string;
  summary: string;
  reason?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  allowDuplicate?: boolean;
}

export interface DiscardFindingResult {
  saved: boolean;
  duplicate: boolean;
  existingRecord?: DiscardedRecord;
  record?: DiscardedRecord;
  message: string;
  sessionSummary: SessionSummary;
}

export interface SourceVisitInput {
  sessionId?: string;
  url: string;
  title?: string;
  accessRestricted?: boolean;
  restrictionReason?: string;
}

export interface SearchCollectedInput {
  sessionId?: string;
  query?: string;
  kind?: FindingKind;
  tag?: string;
  sourceDomain?: string;
  includeDiscarded?: boolean;
  limit?: number;
  offset?: number;
}

export interface SearchCollectedResult {
  sessionId: string;
  totalCollectedMatches: number;
  totalDiscardedMatches: number;
  collected: CollectedRecord[];
  discarded: DiscardedRecord[];
}

export interface ExportDatasetInput {
  sessionId?: string;
  format: ExportFormat;
  includeDiscarded?: boolean;
  saveToWorkspace?: boolean;
  filename?: string;
}

export interface ExportDatasetResult {
  sessionId: string;
  format: ExportFormat;
  filename: string;
  savedPath: string | null;
  recordCount: number;
  content: string;
}

export interface FinishSessionInput {
  sessionId?: string;
  summaryNote?: string;
}

export function getDefaultDataDir(): string {
  if (process.env.RESEARCH_DATA_DIR && process.env.RESEARCH_DATA_DIR.trim()) {
    return path.resolve(process.env.RESEARCH_DATA_DIR.trim());
  }
  const iotaDir = path.join(os.homedir(), '.iota-research', 'data');
  const legacyDir = path.join(os.homedir(), '.mcp-browser-research', 'data');
  if (!fsSync.existsSync(iotaDir) && fsSync.existsSync(legacyDir)) {
    return legacyDir;
  }
  return iotaDir;
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  await fs.writeFile(tempPath, content, 'utf8');
  await fs.rename(tempPath, filePath);
}

function summarizeDataset(dataset: SessionDataset): SessionSummary {
  return {
    id: dataset.session.id,
    topic: dataset.session.topic,
    instructions: dataset.session.instructions,
    status: dataset.session.status,
    createdAt: dataset.session.createdAt,
    updatedAt: dataset.session.updatedAt,
    ...(dataset.session.finishedAt
      ? { finishedAt: dataset.session.finishedAt }
      : {}),
    collectedCount: dataset.collected.length,
    discardedCount: dataset.discarded.length,
    sourceCount: dataset.sources.length,
  };
}

function slugifyTopic(topic: string): string {
  const slug = topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'research';
}

export class ResearchWorkspace {
  public readonly dataDir: string;
  private lockChain: Promise<unknown> = Promise.resolve();

  constructor(dataDir?: string) {
    this.dataDir = dataDir ? path.resolve(dataDir) : getDefaultDataDir();
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lockChain.then(fn, fn);
    this.lockChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private get indexPath(): string {
    return path.join(this.dataDir, 'index.json');
  }

  private getSessionDir(sessionId: string): string {
    const safeId = path.basename(sessionId);
    if (!safeId || safeId !== sessionId || safeId === '.' || safeId === '..') {
      throw new Error(`Invalid session ID: "${sessionId}"`);
    }
    return path.join(this.dataDir, 'sessions', safeId);
  }

  private getSessionJsonPath(sessionId: string): string {
    return path.join(this.getSessionDir(sessionId), 'session.json');
  }

  private getResearchLogPath(sessionId: string): string {
    return path.join(this.getSessionDir(sessionId), 'research-log.md');
  }

  private getExportsDir(sessionId: string): string {
    return path.join(this.getSessionDir(sessionId), 'exports');
  }

  private async readIndex(): Promise<WorkspaceIndex> {
    try {
      const raw = await fs.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as WorkspaceIndex;
      return {
        activeSessionId: parsed.activeSessionId ?? null,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { activeSessionId: null, sessions: [] };
      }
      throw error;
    }
  }

  private async writeIndex(index: WorkspaceIndex): Promise<void> {
    await atomicWriteFile(this.indexPath, JSON.stringify(index, null, 2) + '\n');
  }

  private async readDataset(sessionId: string): Promise<SessionDataset> {
    const filePath = this.getSessionJsonPath(sessionId);
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw) as SessionDataset;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Research session "${sessionId}" was not found.`);
      }
      throw error;
    }
  }

  private async persistDataset(
    dataset: SessionDataset,
    makeActive = false
  ): Promise<SessionSummary> {
    const sessionId = dataset.session.id;
    const summary = summarizeDataset(dataset);

    await atomicWriteFile(
      this.getSessionJsonPath(sessionId),
      JSON.stringify(dataset, null, 2) + '\n'
    );
    await atomicWriteFile(
      this.getResearchLogPath(sessionId),
      renderResearchDocument(dataset)
    );

    const index = await this.readIndex();
    const existingIdx = index.sessions.findIndex((s) => s.id === sessionId);
    if (existingIdx >= 0) {
      index.sessions[existingIdx] = summary;
    } else {
      index.sessions.unshift(summary);
    }
    if (makeActive) {
      index.activeSessionId = sessionId;
    }
    await this.writeIndex(index);

    return summary;
  }

  private async resolveSessionId(explicitId?: string): Promise<string> {
    if (explicitId && explicitId.trim()) {
      return explicitId.trim();
    }
    const index = await this.readIndex();
    if (!index.activeSessionId) {
      throw new Error(
        'No active research session. Call start_research first to begin a session.'
      );
    }
    return index.activeSessionId;
  }

  private upsertSourceInDataset(
    dataset: SessionDataset,
    input: {
      url: string;
      title?: string;
      timestamp: string;
      incrementVisit?: boolean;
      incrementCollected?: boolean;
      incrementDiscarded?: boolean;
      accessRestricted?: boolean;
      restrictionReason?: string;
    }
  ): SourceRecord {
    const normalized = normalizeUrl(input.url);
    let source = dataset.sources.find((s) => s.normalizedUrl === normalized);

    if (!source) {
      source = {
        url: input.url,
        normalizedUrl: normalized,
        ...(input.title ? { title: input.title } : {}),
        firstVisitedAt: input.timestamp,
        lastVisitedAt: input.timestamp,
        visitCount: input.incrementVisit ? 1 : 0,
        collectedCount: input.incrementCollected ? 1 : 0,
        discardedCount: input.incrementDiscarded ? 1 : 0,
        ...(input.accessRestricted !== undefined
          ? { accessRestricted: input.accessRestricted }
          : {}),
        ...(input.restrictionReason
          ? { restrictionReason: input.restrictionReason }
          : {}),
      };
      dataset.sources.push(source);
      return source;
    }

    source.lastVisitedAt = input.timestamp;
    if (input.title && !source.title) {
      source.title = input.title;
    } else if (input.title && input.incrementVisit) {
      source.title = input.title;
    }
    if (input.incrementVisit) {
      source.visitCount += 1;
    }
    if (input.incrementCollected) {
      source.collectedCount += 1;
    }
    if (input.incrementDiscarded) {
      source.discardedCount += 1;
    }
    if (input.accessRestricted !== undefined) {
      source.accessRestricted = input.accessRestricted;
      if (input.restrictionReason) {
        source.restrictionReason = input.restrictionReason;
      }
    }
    return source;
  }

  async init(): Promise<void> {
    await fs.mkdir(path.join(this.dataDir, 'sessions'), { recursive: true });
  }

  async getActiveSessionSummary(): Promise<SessionSummary | null> {
    return this.withLock(async () => {
      const index = await this.readIndex();
      if (!index.activeSessionId) {
        return null;
      }
      const match = index.sessions.find((s) => s.id === index.activeSessionId);
      if (match) {
        return match;
      }
      try {
        const dataset = await this.readDataset(index.activeSessionId);
        return summarizeDataset(dataset);
      } catch {
        return null;
      }
    });
  }

  async listSessions(): Promise<{
    activeSessionId: string | null;
    sessions: SessionSummary[];
  }> {
    return this.withLock(async () => {
      return this.readIndex();
    });
  }

  async startSession(input: StartSessionInput): Promise<{
    session: ResearchSession;
    summary: SessionSummary;
    researchLogPath: string;
  }> {
    const topic = input.topic.trim();
    const instructions = input.instructions.trim();
    if (!topic) {
      throw new Error('Research topic cannot be empty.');
    }
    if (!instructions) {
      throw new Error('Research instructions cannot be empty.');
    }

    return this.withLock(async () => {
      await this.init();
      const now = new Date().toISOString();
      const dateStamp = now.slice(0, 10).replace(/-/g, '');
      const shortUuid = randomUUID().slice(0, 8);
      const id = `${dateStamp}-${slugifyTopic(topic)}-${shortUuid}`;

      const session: ResearchSession = {
        id,
        topic,
        instructions,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };

      const dataset: SessionDataset = {
        session,
        collected: [],
        discarded: [],
        sources: [],
      };

      const summary = await this.persistDataset(dataset, true);
      return {
        session,
        summary,
        researchLogPath: this.getResearchLogPath(id),
      };
    });
  }

  async recordSourceVisit(
    input: SourceVisitInput
  ): Promise<SessionSummary | null> {
    return this.withLock(async () => {
      const index = await this.readIndex();
      const targetId = input.sessionId?.trim() || index.activeSessionId;
      if (!targetId) {
        return null;
      }

      const dataset = await this.readDataset(targetId);
      if (dataset.session.status !== 'active') {
        return summarizeDataset(dataset);
      }

      const now = new Date().toISOString();
      this.upsertSourceInDataset(dataset, {
        url: input.url,
        title: input.title,
        timestamp: now,
        incrementVisit: true,
        accessRestricted: input.accessRestricted,
        restrictionReason: input.restrictionReason,
      });
      dataset.session.updatedAt = now;
      return this.persistDataset(dataset, false);
    });
  }

  async saveFinding(input: SaveFindingInput): Promise<SaveFindingResult> {
    const title = input.title.trim();
    const content = input.content.trim();
    const sourceUrl = input.sourceUrl.trim();
    if (!title) {
      throw new Error('Finding title cannot be empty.');
    }
    if (!content) {
      throw new Error('Finding content cannot be empty.');
    }
    if (!sourceUrl) {
      throw new Error('Finding sourceUrl cannot be empty.');
    }

    return this.withLock(async () => {
      const sessionId = await this.resolveSessionId(input.sessionId);
      const dataset = await this.readDataset(sessionId);
      if (dataset.session.status !== 'active') {
        throw new Error(
          `Research session "${sessionId}" is already finished. Start a new session to collect more data.`
        );
      }

      const kind: FindingKind = input.kind ?? 'fact';
      const normalizedSource = normalizeUrl(sourceUrl);
      const structuredPayload = input.tableData
        ? JSON.stringify(input.tableData)
        : input.structuredData !== undefined
          ? JSON.stringify(input.structuredData)
          : '';

      const contentHash = sha256Hex(
        [
          kind,
          normalizeTextForHash(title),
          normalizeTextForHash(content),
          normalizeTextForHash(structuredPayload),
        ].join('|')
      );
      const sourceHash = sha256Hex(`${contentHash}|${normalizedSource}`);

      const exactDuplicate = dataset.collected.find(
        (item) => item.sourceHash === sourceHash
      );
      if (exactDuplicate && !input.allowDuplicate) {
        return {
          saved: false,
          duplicate: true,
          existingRecord: exactDuplicate,
          contentMatches: [],
          message: `Duplicate record detected from the same source (${sourceUrl}); existing record "${exactDuplicate.id}" preserved without creating a duplicate. Pass allowDuplicate: true if you intentionally want a separate copy.`,
          sessionSummary: summarizeDataset(dataset),
        };
      }

      const contentMatches = dataset.collected.filter(
        (item) => item.contentHash === contentHash
      );

      const now = new Date().toISOString();
      const record: CollectedRecord = {
        id: `rec_${randomUUID().slice(0, 12)}`,
        sessionId,
        kind,
        title,
        content,
        ...(input.tableData ? { tableData: input.tableData } : {}),
        ...(input.structuredData !== undefined
          ? { structuredData: input.structuredData }
          : {}),
        sourceUrl,
        ...(input.sourceTitle ? { sourceTitle: input.sourceTitle.trim() } : {}),
        tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
        ...(input.notes ? { notes: input.notes.trim() } : {}),
        collectedAt: now,
        contentHash,
        sourceHash,
        ...(contentMatches.length > 0
          ? { contentMatchIds: contentMatches.map((m) => m.id) }
          : {}),
      };

      dataset.collected.push(record);
      this.upsertSourceInDataset(dataset, {
        url: sourceUrl,
        title: input.sourceTitle,
        timestamp: now,
        incrementCollected: true,
      });
      dataset.session.updatedAt = now;

      const sessionSummary = await this.persistDataset(dataset, false);
      const message =
        contentMatches.length > 0
          ? `Saved record "${record.id}" as a distinct record. Note: identical content hash was also found in ${contentMatches.length} existing record(s) from another source or forced copy.`
          : `Saved record "${record.id}" to session "${sessionId}".`;

      return {
        saved: true,
        duplicate: false,
        record,
        contentMatches,
        message,
        sessionSummary,
      };
    });
  }

  async discardFinding(
    input: DiscardFindingInput
  ): Promise<DiscardFindingResult> {
    const summaryText = input.summary.trim();
    if (!summaryText) {
      throw new Error('Discarded summary cannot be empty.');
    }

    return this.withLock(async () => {
      const sessionId = await this.resolveSessionId(input.sessionId);
      const dataset = await this.readDataset(sessionId);
      if (dataset.session.status !== 'active') {
        throw new Error(
          `Research session "${sessionId}" is already finished.`
        );
      }

      const normalizedSource = input.sourceUrl
        ? normalizeUrl(input.sourceUrl)
        : '';
      const contentHash = sha256Hex(
        `${normalizeTextForHash(summaryText)}|${normalizedSource}`
      );

      const existing = dataset.discarded.find(
        (d) => d.contentHash === contentHash
      );
      if (existing && !input.allowDuplicate) {
        return {
          saved: false,
          duplicate: true,
          existingRecord: existing,
          message: `Duplicate discarded entry detected; existing discarded record "${existing.id}" preserved.`,
          sessionSummary: summarizeDataset(dataset),
        };
      }

      const now = new Date().toISOString();
      const record: DiscardedRecord = {
        id: `dis_${randomUUID().slice(0, 12)}`,
        sessionId,
        summary: summaryText,
        ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
        ...(input.sourceUrl?.trim()
          ? { sourceUrl: input.sourceUrl.trim() }
          : {}),
        ...(input.sourceTitle?.trim()
          ? { sourceTitle: input.sourceTitle.trim() }
          : {}),
        discardedAt: now,
        contentHash,
      };

      dataset.discarded.push(record);
      if (input.sourceUrl?.trim()) {
        this.upsertSourceInDataset(dataset, {
          url: input.sourceUrl.trim(),
          title: input.sourceTitle,
          timestamp: now,
          incrementDiscarded: true,
        });
      }
      dataset.session.updatedAt = now;

      const sessionSummary = await this.persistDataset(dataset, false);
      return {
        saved: true,
        duplicate: false,
        record,
        message: `Recorded discarded item "${record.id}" in session "${sessionId}".`,
        sessionSummary,
      };
    });
  }

  async getResearchLog(sessionId?: string): Promise<{
    sessionSummary: SessionSummary;
    researchLogPath: string;
    markdown: string;
  }> {
    return this.withLock(async () => {
      const targetId = await this.resolveSessionId(sessionId);
      const dataset = await this.readDataset(targetId);
      const markdown = renderResearchDocument(dataset);
      return {
        sessionSummary: summarizeDataset(dataset),
        researchLogPath: this.getResearchLogPath(targetId),
        markdown,
      };
    });
  }

  async searchCollectedData(
    input: SearchCollectedInput
  ): Promise<SearchCollectedResult> {
    return this.withLock(async () => {
      const sessionId = await this.resolveSessionId(input.sessionId);
      const dataset = await this.readDataset(sessionId);
      const query = input.query?.trim().toLowerCase() ?? '';
      const tag = input.tag?.trim().toLowerCase() ?? '';
      const sourceDomain = input.sourceDomain?.trim().toLowerCase() ?? '';
      const offset = Math.max(0, input.offset ?? 0);
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));

      const matchedCollected = dataset.collected.filter((item) => {
        if (input.kind && item.kind !== input.kind) {
          return false;
        }
        if (tag && !item.tags.some((t) => t.toLowerCase() === tag)) {
          return false;
        }
        if (sourceDomain) {
          try {
            const host = new URL(item.sourceUrl).hostname.toLowerCase();
            if (!host.includes(sourceDomain)) {
              return false;
            }
          } catch {
            if (!item.sourceUrl.toLowerCase().includes(sourceDomain)) {
              return false;
            }
          }
        }
        if (query) {
          const haystack = [
            item.title,
            item.content,
            item.notes ?? '',
            item.sourceUrl,
            item.sourceTitle ?? '',
            item.tags.join(' '),
            item.tableData ? JSON.stringify(item.tableData) : '',
            item.structuredData !== undefined
              ? JSON.stringify(item.structuredData)
              : '',
          ]
            .join('\n')
            .toLowerCase();
          if (!haystack.includes(query)) {
            return false;
          }
        }
        return true;
      });

      const matchedDiscarded = input.includeDiscarded
        ? dataset.discarded.filter((item) => {
            if (sourceDomain && item.sourceUrl) {
              if (!item.sourceUrl.toLowerCase().includes(sourceDomain)) {
                return false;
              }
            }
            if (query) {
              const haystack = [
                item.summary,
                item.reason ?? '',
                item.sourceUrl ?? '',
                item.sourceTitle ?? '',
              ]
                .join('\n')
                .toLowerCase();
              return haystack.includes(query);
            }
            return true;
          })
        : [];

      return {
        sessionId,
        totalCollectedMatches: matchedCollected.length,
        totalDiscardedMatches: matchedDiscarded.length,
        collected: matchedCollected.slice(offset, offset + limit),
        discarded: matchedDiscarded.slice(offset, offset + limit),
      };
    });
  }

  async exportDataset(input: ExportDatasetInput): Promise<ExportDatasetResult> {
    return this.withLock(async () => {
      const sessionId = await this.resolveSessionId(input.sessionId);
      const dataset = await this.readDataset(sessionId);
      const formatted = formatDatasetExport(dataset, {
        format: input.format,
        includeDiscarded: input.includeDiscarded,
      });

      const filename = sanitizeExportFilename(
        input.filename,
        sessionId,
        formatted.extension
      );

      let savedPath: string | null = null;
      if (input.saveToWorkspace !== false) {
        const exportsDir = this.getExportsDir(sessionId);
        const resolved = path.resolve(exportsDir, filename);
        const resolvedDir = path.resolve(exportsDir);
        if (!resolved.startsWith(resolvedDir + path.sep)) {
          throw new Error('Invalid export filename path.');
        }
        await atomicWriteFile(resolved, formatted.content);
        savedPath = resolved;
      }

      return {
        sessionId,
        format: formatted.format,
        filename,
        savedPath,
        recordCount: formatted.recordCount,
        content: formatted.content,
      };
    });
  }

  async finishSession(input: FinishSessionInput = {}): Promise<{
    session: ResearchSession;
    summary: SessionSummary;
    researchLogPath: string;
    markdown: string;
  }> {
    return this.withLock(async () => {
      const sessionId = await this.resolveSessionId(input.sessionId);
      const dataset = await this.readDataset(sessionId);
      const now = new Date().toISOString();

      dataset.session.status = 'finished';
      dataset.session.finishedAt = now;
      dataset.session.updatedAt = now;
      if (input.summaryNote?.trim()) {
        dataset.session.summaryNote = input.summaryNote.trim();
      }

      const summary = await this.persistDataset(dataset, false);
      const markdown = renderResearchDocument(dataset);
      return {
        session: dataset.session,
        summary,
        researchLogPath: this.getResearchLogPath(sessionId),
        markdown,
      };
    });
  }
}
