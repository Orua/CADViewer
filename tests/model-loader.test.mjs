import assert from 'node:assert/strict';
import test from 'node:test';
import { readModelGeometry } from '../cad-viewer/model-loader.js';

function stubWorkers(t, responses) {
  const requests = [];
  const previousWorker = globalThis.Worker;
  globalThis.Worker = class {
    postMessage(request) {
      const response = responses[requests.length];
      requests.push({ request, worker: this });
      if (response) queueMicrotask(() => this.onmessage?.({ data: response }));
    }

    terminate() { this.terminated = true; }
  };
  t.after(() => {
    if (previousWorker) globalThis.Worker = previousWorker;
    else delete globalThis.Worker;
  });
  return requests;
}

test('BRep memory failure reuses the source and retries once with a coarser mesh', async (t) => {
  const memoryError = { type: 'error', message: 'out of memory', memoryError: true };
  const requests = stubWorkers(t, [memoryError, memoryError]);
  const source = new Blob(['model']);
  const stages = [];
  const signal = new AbortController().signal;

  await assert.rejects(readModelGeometry(source, 'step', signal, ({ phase }) => stages.push(phase)), /out of memory/);
  assert.deepEqual(stages, ['retry']);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ request, worker }) => request.file === source && worker.terminated));
  assert.equal(requests[0].request.parameters.linearDeflection, 0.0005);
  assert.equal(requests[1].request.parameters.linearDeflection, 0.002);
  assert.equal(requests[1].request.parameters.angularDeflection, 0.32);
});

test('a large IGES file gets the preview budget while STL keeps its source triangles', async (t) => {
  const geometry = { triangles: 12 };
  const result = { type: 'result', geometry };
  const requests = stubWorkers(t, [result, result]);
  const source = new Blob([new Uint8Array(8 * 1024 * 1024)]);
  const signal = new AbortController().signal;

  assert.deepEqual(await readModelGeometry(source, 'iges', signal, () => {}), { geometry, coarsened: true });
  assert.deepEqual(await readModelGeometry(source, 'stl', signal, () => {}), { geometry, coarsened: false });
  assert.equal(requests[0].request.parameters.angularDeflection, 0.20);
  assert.equal(requests[1].request.parameters, null);
});

test('cancel terminates the pending worker and prevents another attempt', async (t) => {
  const requests = stubWorkers(t, []);
  const controller = new AbortController();
  const pending = readModelGeometry(new Blob(['model']), 'brep', controller.signal, () => {});
  controller.abort();

  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(requests.length, 1);
  assert.ok(requests[0].worker.terminated);
});
