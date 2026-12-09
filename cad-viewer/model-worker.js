const importMethods = {
  step: 'ReadStepFile',
  iges: 'ReadIgesFile',
  brep: 'ReadBrepFile',
};

async function loadOpenCascade() {
  const directory = new URL('./vendor/occt-import-js/', self.location.href);
  importScripts(new URL('occt-import-js.js', directory).href);
  return occtimportjs({ locateFile: (path) => new URL(path, directory).href });
}

self.onmessage = async ({ data: { file, format, parameters } }) => {
  try {
    const [{ parseStl, geometryFromOcctResult }, buffer, occt] = await Promise.all([
      import('./model-geometry.js?v=20261209-cylinder-normals'),
      file.arrayBuffer(),
      format === 'stl' ? null : loadOpenCascade(),
    ]);
    let geometry;
    if (format === 'stl') {
      geometry = parseStl(buffer);
    } else {
      const method = importMethods[format];
      if (!method || typeof occt[method] !== 'function') throw new Error('不支持的三维模型格式。');
      const result = occt[method](new Uint8Array(buffer), parameters);
      if (!result?.success) throw new Error('三维模型解析失败。');
      self.postMessage({ type: 'preparing' });
      geometry = geometryFromOcctResult(result, format.toUpperCase());
    }

    const { positions, normals, colors, metalness, surfaceBoundaries } = geometry;
    self.postMessage({ type: 'result', geometry }, [
      positions.buffer, normals.buffer, colors.buffer, metalness.buffer, surfaceBoundaries.buffer,
    ]);
  } catch (error) {
    const message = error?.message || String(error);
    const memoryError = error instanceof WebAssembly.RuntimeError ||
      /out of memory|memory access out of bounds|cannot (grow|enlarge) memory|array buffer allocation failed|invalid typed array length/i.test(message);
    self.postMessage({ type: 'error', message, memoryError });
  }
};
