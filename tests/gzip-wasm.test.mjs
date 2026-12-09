import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { initWithCompressedWasm } from '../scripts/webcad-runtime/gzip-wasm.mjs';

const url = 'https://example.test/viewer/kernel.wasm-gzip.bin';
const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const options = { locateFile: name => name };

test('streams and instantiates the compressed kernel', async t => {
  t.mock.method(globalThis, 'fetch', async (path, request) => {
    assert.equal(path, url);
    assert.equal(request.cache, 'force-cache');
    return new Response(gzipSync(wasm));
  });
  const actual = await initWithCompressedWasm(async config => {
    assert.equal(config.locateFile, options.locateFile);
    return new Promise(resolve => config.instantiateWasm({}, (instance, module) => {
      assert.ok(instance instanceof WebAssembly.Instance);
      assert.ok(module instanceof WebAssembly.Module);
      resolve('compressed');
    }));
  }, options, url);
  assert.equal(actual, 'compressed');
});

test('uses the standard kernel when gzip is missing or invalid', async t => {
  t.mock.method(console, 'warn', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const init = t.mock.fn(async config => config);
  assert.equal(await initWithCompressedWasm(init, options, url), options);
  fetch.mock.mockImplementation(async () => new Response('corrupt gzip'));
  assert.equal(await initWithCompressedWasm(init, options, url), options);
  assert.equal(init.mock.callCount(), 2);
});
