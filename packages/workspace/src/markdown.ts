import type {
  CollectedRecord,
  DiscardedRecord,
  SessionDataset,
  SourceRecord,
} from '@iota-research/shared';

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function renderMarkdownTable(headers: string[], rows: string[][]): string {
  const columnCount = Math.max(
    headers.length,
    ...rows.map((row) => row.length),
    1
  );
  const normalizedHeaders = Array.from({ length: columnCount }, (_, idx) =>
    escapeMdCell(headers[idx] ?? `Column ${idx + 1}`)
  );
  const separator = Array.from({ length: columnCount }, () => '---');
  const lines = [
    `| ${normalizedHeaders.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
  ];

  for (const row of rows) {
    const cells = Array.from({ length: columnCount }, (_, idx) =>
      escapeMdCell(row[idx] ?? '')
    );
    lines.push(`| ${cells.join(' | ')} |`);
  }

  return lines.join('\n');
}

function renderCollectedItem(record: CollectedRecord, index: number): string {
  const lines: string[] = [];
  lines.push(`### ${index + 1}. ${record.title}`);
  lines.push('');
  lines.push(`- **Record ID:** \`${record.id}\``);
  lines.push(`- **Kind:** ${record.kind}`);
  lines.push(
    `- **Source:** ${record.sourceTitle ? `[${record.sourceTitle}](${record.sourceUrl})` : record.sourceUrl}`
  );
  lines.push(`- **Source URL:** ${record.sourceUrl}`);
  lines.push(`- **Collected At:** ${record.collectedAt}`);
  if (record.tags.length > 0) {
    lines.push(`- **Tags:** ${record.tags.map((t) => `\`${t}\``).join(', ')}`);
  }
  if (record.contentMatchIds && record.contentMatchIds.length > 0) {
    lines.push(
      `- **Matching Content Records:** ${record.contentMatchIds.map((id) => `\`${id}\``).join(', ')}`
    );
  }
  lines.push('');
  lines.push(record.content);

  if (record.tableData) {
    lines.push('');
    lines.push(
      renderMarkdownTable(record.tableData.headers, record.tableData.rows)
    );
  }

  if (record.structuredData !== undefined) {
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(record.structuredData, null, 2));
    lines.push('```');
  }

  if (record.notes) {
    lines.push('');
    lines.push(`> **Notes:** ${record.notes}`);
  }

  return lines.join('\n');
}

function renderDiscardedItem(record: DiscardedRecord, index: number): string {
  const lines: string[] = [];
  lines.push(`### ${index + 1}. ${record.summary}`);
  lines.push('');
  lines.push(`- **Record ID:** \`${record.id}\``);
  lines.push(`- **Discarded At:** ${record.discardedAt}`);
  if (record.sourceUrl) {
    lines.push(
      `- **Source:** ${record.sourceTitle ? `[${record.sourceTitle}](${record.sourceUrl})` : record.sourceUrl}`
    );
  }
  if (record.reason) {
    lines.push(`- **Reason:** ${record.reason}`);
  }
  return lines.join('\n');
}

function renderSourceItem(source: SourceRecord, index: number): string {
  const titlePart = source.title ? ` — ${source.title}` : '';
  const restrictionPart = source.accessRestricted
    ? ` _(access restricted: ${source.restrictionReason ?? 'restricted'})_`
    : '';
  return [
    `${index + 1}. ${source.url}${titlePart}${restrictionPart}`,
    `   - Visits: ${source.visitCount} | Collected: ${source.collectedCount} | Discarded: ${source.discardedCount}`,
    `   - First visited: ${source.firstVisitedAt} | Last visited: ${source.lastVisitedAt}`,
  ].join('\n');
}

export function renderResearchDocument(dataset: SessionDataset): string {
  const { session, collected, discarded, sources } = dataset;
  const sections: string[] = [];

  sections.push(`# Research Document: ${session.topic}`);
  sections.push('');
  sections.push('## Research Information');
  sections.push('');
  sections.push(`- **Session ID:** \`${session.id}\``);
  sections.push(`- **Topic:** ${session.topic}`);
  sections.push(`- **Status:** ${session.status}`);
  sections.push(`- **Created At:** ${session.createdAt}`);
  sections.push(`- **Updated At:** ${session.updatedAt}`);
  if (session.finishedAt) {
    sections.push(`- **Finished At:** ${session.finishedAt}`);
  }
  sections.push(`- **Collected Records:** ${collected.length}`);
  sections.push(`- **Discarded Records:** ${discarded.length}`);
  sections.push(`- **Tracked Sources:** ${sources.length}`);
  sections.push('');
  sections.push('### Instructions');
  sections.push('');
  sections.push(session.instructions);

  if (session.summaryNote) {
    sections.push('');
    sections.push('### Session Summary Note');
    sections.push('');
    sections.push(session.summaryNote);
  }

  sections.push('');
  sections.push('## Collected Information');
  sections.push('');
  if (collected.length === 0) {
    sections.push('_No information collected yet._');
  } else {
    sections.push(
      collected.map((item, idx) => renderCollectedItem(item, idx)).join('\n\n')
    );
  }

  sections.push('');
  sections.push('## Discarded Information');
  sections.push('');
  if (discarded.length === 0) {
    sections.push('_No information discarded yet._');
  } else {
    sections.push(
      discarded.map((item, idx) => renderDiscardedItem(item, idx)).join('\n\n')
    );
  }

  sections.push('');
  sections.push('## Sources');
  sections.push('');
  if (sources.length === 0) {
    sections.push('_No sources visited yet._');
  } else {
    sections.push(sources.map((s, idx) => renderSourceItem(s, idx)).join('\n'));
  }

  sections.push('');
  return sections.join('\n');
}
