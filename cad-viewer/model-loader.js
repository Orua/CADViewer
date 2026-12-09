const LARGE_MODEL_BYTES = 8 * 1024 * 1024;
const MODEL_TIMEOUT_MS = 120_000;

function readModel(file, format, parameters, signal, onProgress) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./model-worker.js?v=20261209-cylinder-normals', import.meta.url));
    function finish(callback, value) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      callback(value);
    }
    const abort = () => finish(reject, signal.reason);
    const fail = (message, retryable = false) => finish(reject, Object.assign(new Error(message), { retryable }));
    const timer = setTimeout(() => fail('三维模型解析超时。', true), MODEL_TIMEOUT_MS);
    signal.addEventListener('abort', abort, { once: true });

    worker.onmessage = ({ data }) => {
      if (data.type === 'preparing') onProgress({ phase: 'preparing' });
      if (data.type === 'result') finish(resolve, data.geometry);
      if (data.type === 'error') fail(data.message || '三维模型解析失败。', data.memoryError);
    };
    worker.onerror = (event) => fail(event.message || '三维模型 Worker 运行失败。');
    worker.onmessageerror = () => fail('无法接收三维模型网格。');
    try {
      worker.postMessage({ file, format, parameters });
    } catch (error) {
      finish(reject, error);
    }
  });
}

export async function readModelGeometry(file, format, signal, onProgress) {
  if (format === 'stl') {
    return { geometry: await readModel(file, format, null, signal, onProgress), coarsened: false };
  }

  // Match the WebCAD size trigger using the tessellation controls exposed by
  // occt-import-js. Preserve the fine settings for ordinary parts.
  const large = file.size >= LARGE_MODEL_BYTES;
  const parameters = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: large ? 0.001 : 0.0005,
    angularDeflection: large ? 0.20 : 0.08,
  };
  try {
    return { geometry: await readModel(file, format, parameters, signal, onProgress), coarsened: large };
  } catch (error) {
    if (!error.retryable) throw error;
    signal.throwIfAborted();
    onProgress({ phase: 'retry' });
    const coarser = {
      ...parameters,
      linearDeflection: parameters.linearDeflection * 4,
      angularDeflection: Math.min(parameters.angularDeflection * 4, 0.5),
    };
    return { geometry: await readModel(file, format, coarser, signal, onProgress), coarsened: true };
  }
}
