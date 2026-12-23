import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { escapeCsvCell, sha256Hex } from '@iota-research/shared';
import { ResearchWorkspace } from './workspace.js';

test('sha256Hex matches Node crypto sha256', () => {
  const inputs = ['', 'hello world', 'UTF-8 café 🚀 data | pipe'];
  for (const input of inputs) {
    const expected = createHash('sha256').update(input, 'utf8').digest('hex');
    assert.equal(sha256Hex(input), expected);
  }
});

test('escapeCsvCell handles commas, quotes, newlines, and structured types', () => {
  assert.equal(escapeCsvCell('plain'), 'plain');
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(escapeCsvCell(42), '42');
  assert.equal(escapeCsvCell(true), 'true');
  assert.equal(escapeCsvCell(['a', 'b']), '"[""a"",""b""]"');
});

test('ResearchWorkspace persists sessions, detects duplicates safely, and exports formats', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-research-ws-'));
  try {
    const workspace = new ResearchWorkspace(tmpDir);
    const started = await workspace.startSession({
      topic: 'Open Source Vector Databases',
      instructions: 'Collect licensing, storage engine, and benchmark notes with sources.',
    });

    assert.equal(started.session.status, 'active');

    await workspace.recordSourceVisit({
      url: 'https://example.org/db-a',
      title: 'DB A Docs',
    });

    const firstSave = await workspace.saveFinding({
      kind: 'table',
      title: 'DB A Comparison',
      content: 'Benchmark summary for DB A',
      sourceUrl: 'https://example.org/db-a',
      sourceTitle: 'DB A Docs',
      tags: ['benchmark', 'storage'],
      notes: 'Includes "quoted", comma, and\nnewline text',
      tableData: {
        headers: ['Metric', 'Value'],
        rows: [
          ['QPS', '12,400'],
          ['License', 'Apache-2.0'],
        ],
      },
    });
    assert.equal(firstSave.saved, true);
    assert.equal(firstSave.duplicate, false);

    // Exact same content + same normalized URL -> duplicate flagged, not blindly duplicated
    const dupSameSource = await workspace.saveFinding({
      kind: 'table',
      title: 'DB A Comparison',
      content: 'Benchmark summary for DB A',
      sourceUrl: 'https://example.org/db-a/#section',
      tableData: {
        headers: ['Metric', 'Value'],
        rows: [
          ['QPS', '12,400'],
          ['License', 'Apache-2.0'],
        ],
      },
    });
    assert.equal(dupSameSource.saved, false);
    assert.equal(dupSameSource.duplicate, true);
    assert.equal(dupSameSource.existingRecord?.id, firstSave.record?.id);

    // Same content + DIFFERENT URL -> kept as distinct record with contentMatchIds
    const sameContentDifferentUrl = await workspace.saveFinding({
      kind: 'table',
      title: 'DB A Comparison',
      content: 'Benchmark summary for DB A',
      sourceUrl: 'https://mirror.example.org/db-a',
      tableData: {
        headers: ['Metric', 'Value'],
        rows: [
          ['QPS', '12,400'],
          ['License', 'Apache-2.0'],
        ],
      },
    });
    assert.equal(sameContentDifferentUrl.saved, true);
    assert.equal(sameContentDifferentUrl.contentMatches.length, 1);
    assert.deepEqual(sameContentDifferentUrl.record?.contentMatchIds, [
      firstSave.record?.id,
    ]);

    // Concurrent saves preserve all records
    await Promise.all([
      workspace.saveFinding({
        kind: 'fact',
        title: 'Fact 1',
        content: 'Supports HNSW index',
        sourceUrl: 'https://example.org/db-a',
      }),
      workspace.saveFinding({
        kind: 'fact',
        title: 'Fact 2',
        content: 'Written in Rust',
        sourceUrl: 'https://example.org/db-a',
      }),
    ]);

    const discard = await workspace.discardFinding({
      summary: 'Marketing blog claim without methodology',
      reason: 'No reproducible benchmark parameters provided',
      sourceUrl: 'https://blog.example.org/hype',
    });
    assert.equal(discard.saved, true);

    const log = await workspace.getResearchLog();
    assert.match(log.markdown, /## Research Information/);
    assert.match(log.markdown, /## Collected Information/);
    assert.match(log.markdown, /## Discarded Information/);
    assert.match(log.markdown, /## Sources/);
    assert.match(log.markdown, /\| Metric \| Value \|/);
    assert.match(log.markdown, /No reproducible benchmark parameters provided/);

    const search = await workspace.searchCollectedData({
      query: 'HNSW',
    });
    assert.equal(search.totalCollectedMatches, 1);
    assert.equal(search.collected[0].title, 'Fact 1');

    // Exports + path traversal protection
    const csvExport = await workspace.exportDataset({
      format: 'csv',
      includeDiscarded: true,
      filename: '../../outside-attempt.csv',
    });
    assert.ok(csvExport.savedPath);
    assert.ok(
      csvExport.savedPath.startsWith(
        path.join(tmpDir, 'sessions', started.session.id, 'exports')
      )
    );
    assert.match(csvExport.content, /"Includes ""quoted"", comma, and\nnewline text"/);
    assert.equal(csvExport.recordCount, 5);

    const jsonlExport = await workspace.exportDataset({ format: 'jsonl' });
    const jsonlLines = jsonlExport.content.trim().split('\n');
    assert.equal(jsonlLines.length, 4);
    assert.equal(JSON.parse(jsonlLines[0]).sourceUrl, 'https://example.org/db-a');

    const jsonExport = await workspace.exportDataset({ format: 'json' });
    const parsedJson = JSON.parse(jsonExport.content);
    assert.equal(parsedJson.collected.length, 4);
    assert.equal(parsedJson.sources.length, 3);

    const mdExport = await workspace.exportDataset({ format: 'markdown' });
    assert.match(mdExport.content, /# Research Document: Open Source Vector Databases/);

    const finished = await workspace.finishSession({
      summaryNote: 'Completed initial survey.',
    });
    assert.equal(finished.session.status, 'finished');
    assert.match(finished.markdown, /Completed initial survey\./);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
