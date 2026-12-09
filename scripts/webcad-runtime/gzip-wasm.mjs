export async function initWithCompressedWasm(init, options, url) {
  if (typeof DecompressionStream !== 'function' || typeof WebAssembly.compileStreaming !== 'function') {
    return init(options);
  }

  try {
    const response = await fetch(url, { cache: 'force-cache' });
    if (response.ok && response.body) {
      const body = response.body.pipeThrough(new DecompressionStream('gzip'));
      const module = await WebAssembly.compileStreaming(new Response(body, {
        headers: { 'Content-Type': 'application/wasm' },
      }));
      return await init({
        ...options,
        instantiateWasm(imports, receiveInstance) {
          receiveInstance(new WebAssembly.Instance(module, imports), module);
        },
      });
    }
  } catch (error) {
    console.warn('Compressed CAD kernel could not start. Loading the standard kernel.', error);
  }

  return init(options);
}
