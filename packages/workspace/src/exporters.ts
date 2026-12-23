import {
  escapeCsvCell,
  type CollectedRecord,
  type DiscardedRecord,
  type ExportFormat,
  type SessionDataset,
} from '@iota-research/shared';
import { renderResearchDocument } from './markdown.js';

export interface ExportOptions {
  format: ExportFormat;
  includeDiscarded?: boolean;
}

export interface ExportOutput {
  format: ExportFormat;
  extension: string;
  mimeType: string;
  content: string;
  recordCount: number;
}

function buildCsvContent(
  dataset: SessionDataset,
  includeDiscarded: boolean
): { content: string; recordCount: number } {
  const headers = [
    'record_type',
    'id',
    'session_id',
    'kind',
    'title_or_summary',
    'content',
    'source_url',
    'source_title',
    'timestamp',
    'tags',
    'notes_or_reason',
    'table_headers',
    'table_rows',
    'structured_data',
    'content_hash',
  ];

  const rows: string[] = [headers.map((h) => escapeCsvCell(h)).join(',')];

  for (const item of dataset.collected) {
    const row = [
      'collected',
      item.id,
      item.sessionId,
      item.kind,
      item.title,
      item.content,
      item.sourceUrl,
      item.sourceTitle ?? '',
      item.collectedAt,
      item.tags.join('; '),
      item.notes ?? '',
      item.tableData ? item.tableData.headers : '',
      item.tableData ? item.tableData.rows : '',
      item.structuredData !== undefined ? item.structuredData : '',
      item.contentHash,
    ];
    rows.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }

  let count = dataset.collected.length;
  if (includeDiscarded) {
    for (const item of dataset.discarded) {
      const row = [
        'discarded',
        item.id,
        item.sessionId,
        'discarded',
        item.summary,
        '',
        item.sourceUrl ?? '',
        item.sourceTitle ?? '',
        item.discardedAt,
        '',
        item.reason ?? '',
        '',
        '',
        '',
        item.contentHash,
      ];
      rows.push(row.map((cell) => escapeCsvCell(cell)).join(','));
      count += 1;
    }
  }

  return {
    content: rows.join('\r\n') + '\r\n',
    recordCount: count,
  };
}

export function formatDatasetExport(
  dataset: SessionDataset,
  options: ExportOptions
): ExportOutput {
  const includeDiscarded = Boolean(options.includeDiscarded);

  switch (options.format) {
    case 'json': {
      const payload = {
        exportedAt: new Date().toISOString(),
        session: dataset.session,
        collected: dataset.collected,
        ...(includeDiscarded ? { discarded: dataset.discarded } : {}),
        sources: dataset.sources,
      };
      return {
        format: 'json',
        extension: 'json',
        mimeType: 'application/json',
        content: JSON.stringify(payload, null, 2) + '\n',
        recordCount:
          dataset.collected.length +
          (includeDiscarded ? dataset.discarded.length : 0),
      };
    }

    case 'jsonl': {
      const lines: string[] = [];
      for (const item of dataset.collected) {
        const entry: Record<string, unknown> = {
          recordType: 'collected',
          sessionTopic: dataset.session.topic,
          ...item,
        };
        lines.push(JSON.stringify(entry));
      }
      if (includeDiscarded) {
        for (const item of dataset.discarded) {
          const entry: Record<string, unknown> = {
            recordType: 'discarded',
            sessionTopic: dataset.session.topic,
            ...item,
          };
          lines.push(JSON.stringify(entry));
        }
      }
      return {
        format: 'jsonl',
        extension: 'jsonl',
        mimeType: 'application/x-ndjson',
        content: lines.length > 0 ? lines.join('\n') + '\n' : '',
        recordCount: lines.length,
      };
    }

    case 'csv': {
      const { content, recordCount } = buildCsvContent(
        dataset,
        includeDiscarded
      );
      return {
        format: 'csv',
        extension: 'csv',
        mimeType: 'text/csv;charset=utf-8',
        content,
        recordCount,
      };
    }

    case 'markdown': {
      const filteredDataset: SessionDataset = includeDiscarded
        ? dataset
        : {
            ...dataset,
            discarded: [],
          };
      const content = renderResearchDocument(filteredDataset);
      return {
        format: 'markdown',
        extension: 'md',
        mimeType: 'text/markdown;charset=utf-8',
        content,
        recordCount:
          dataset.collected.length +
          (includeDiscarded ? dataset.discarded.length : 0),
      };
    }
  }
}

export function sanitizeExportFilename(
  rawName: string | undefined,
  sessionId: string,
  extension: string
): string {
  const fallback = `${sessionId}-export.${extension}`;
  if (!rawName || !rawName.trim()) {
    return fallback;
  }
  const base = rawName.trim().split(/[\\/]/).pop() ?? fallback;
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned.endsWith(`.${extension}`) ? cleaned : `${cleaned}.${extension}`;
}

export type { CollectedRecord, DiscardedRecord };
