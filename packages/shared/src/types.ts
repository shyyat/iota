export type SessionStatus = 'active' | 'finished';

export type FindingKind =
  | 'fact'
  | 'table'
  | 'quote'
  | 'statistic'
  | 'entity'
  | 'other';

export type ExportFormat = 'json' | 'jsonl' | 'csv' | 'markdown';

export interface ResearchSession {
  id: string;
  topic: string;
  instructions: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  summaryNote?: string;
}

export interface HeadingNode {
  level: number;
  text: string;
  id?: string;
}

export interface ExtractedTable {
  index: number;
  caption?: string;
  nearbyHeading?: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  offset: number;
  truncated: boolean;
}

export interface ExtractedLink {
  text: string;
  href: string;
  title?: string;
  isExternal: boolean;
  sectionHeading?: string;
}

export interface PageMetadata {
  description?: string;
  author?: string;
  publishedAt?: string;
  siteName?: string;
  language?: string;
  canonicalUrl?: string;
  keywords?: string[];
}

export interface ExtractedPage {
  tabId: number;
  url: string;
  title: string;
  collectedAt: string;
  headings: HeadingNode[];
  text: string;
  totalTextLength: number;
  offset: number;
  nextOffset: number | null;
  hasMore: boolean;
  metadata: PageMetadata;
  accessRestricted?: boolean;
  restrictionReason?: string;
}

export interface PageLinksResult {
  tabId: number;
  url: string;
  title: string;
  collectedAt: string;
  totalLinks: number;
  offset: number;
  hasMore: boolean;
  links: ExtractedLink[];
  accessRestricted?: boolean;
  restrictionReason?: string;
}

export interface PageTablesResult {
  tabId: number;
  url: string;
  title: string;
  collectedAt: string;
  totalTables: number;
  tables: ExtractedTable[];
  accessRestricted?: boolean;
  restrictionReason?: string;
}

export interface CollectedRecord {
  id: string;
  sessionId: string;
  kind: FindingKind;
  title: string;
  content: string;
  structuredData?: Record<string, unknown> | Array<Record<string, unknown>>;
  tableData?: {
    headers: string[];
    rows: string[][];
  };
  sourceUrl: string;
  sourceTitle?: string;
  tags: string[];
  notes?: string;
  collectedAt: string;
  contentHash: string;
  sourceHash: string;
  contentMatchIds?: string[];
}

export interface DiscardedRecord {
  id: string;
  sessionId: string;
  summary: string;
  reason?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  discardedAt: string;
  contentHash: string;
}

export interface SourceRecord {
  url: string;
  normalizedUrl: string;
  title?: string;
  firstVisitedAt: string;
  lastVisitedAt: string;
  visitCount: number;
  collectedCount: number;
  discardedCount: number;
  accessRestricted?: boolean;
  restrictionReason?: string;
}

export interface BrowserTabInfo {
  id: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  status?: string;
  accessible: boolean;
}

export interface SessionSummary {
  id: string;
  topic: string;
  instructions: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  collectedCount: number;
  discardedCount: number;
  sourceCount: number;
}

export interface ExtensionStatusSnapshot {
  connected: boolean;
  activity: string;
  lastError?: string;
  session: SessionSummary | null;
}

export interface SessionDataset {
  session: ResearchSession;
  collected: CollectedRecord[];
  discarded: DiscardedRecord[];
  sources: SourceRecord[];
}
