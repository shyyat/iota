#!/usr/bin/env node
import { loadOrCreateBridgeToken } from './auth.js';

export function encodeNativeMessage(payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  return Buffer.concat([header, json]);
}

export async function readSingleNativeMessage(
  stream: NodeJS.ReadableStream = process.stdin
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let expectedLength: number | null = null;

  return new Promise((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const combined = Buffer.concat(chunks);
      if (expectedLength === null && combined.length >= 4) {
        expectedLength = combined.readUInt32LE(0);
      }
      if (expectedLength !== null && combined.length >= 4 + expectedLength) {
        cleanup();
        const body = combined.subarray(4, 4 + expectedLength).toString('utf8');
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      }
    };

    const onEnd = () => {
      cleanup();
      resolve({});
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
    };

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}

async function main(): Promise<void> {
  await readSingleNativeMessage();
  const tokenInfo = await loadOrCreateBridgeToken();
  const port = process.env.BRIDGE_PORT?.trim() || '17392';
  const response = {
    ok: true,
    bridgeUrl: `ws://127.0.0.1:${port}`,
    bridgeToken: tokenInfo.token,
  };
  process.stdout.write(encodeNativeMessage(response));
}

const isEntrypoint =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '');

if (isEntrypoint) {
  main().catch((error) => {
    process.stdout.write(
      encodeNativeMessage({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    );
    process.exit(1);
  });
}
