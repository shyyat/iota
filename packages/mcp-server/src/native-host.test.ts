import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  encodeNativeMessage,
  readSingleNativeMessage,
} from './native-host.js';

test('native messaging encodes and decodes length-prefixed JSON frames', async () => {
  const payload = { action: 'get_bridge_config', count: 2 };
  const frame = encodeNativeMessage(payload);

  const length = frame.readUInt32LE(0);
  assert.equal(length, frame.length - 4);

  const stream = new PassThrough();
  const decodedPromise = readSingleNativeMessage(stream);
  stream.write(frame.subarray(0, 3));
  stream.write(frame.subarray(3));
  stream.end();

  const decoded = await decodedPromise;
  assert.deepEqual(decoded, payload);
});
