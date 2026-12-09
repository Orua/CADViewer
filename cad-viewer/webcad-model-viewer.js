import { ModelViewer3D } from './model-viewer.js?v=20261209-cylinder-normals';
import { readModelGeometry } from './model-loader.js?v=20261209-cylinder-normals';

const timeoutMs = 120_000;
const abortReason = () => new DOMException('Model import cancelled.', 'AbortError');
const runtimeDirectory = new URL('./webcad-runtime/', import.meta.url);

async function loadPreviewManifest() {
  const response = await fetch(new URL('preview-runtime.json', runtimeDirectory), { cache: 'no-cache' });
  if (!response.ok) throw new Error('The shared preview runtime is unavailable.');
  const manifest = await response.json();
  if (manifest.version !== 1 || !/^viewport-[a-f0-9]{16}\.js$/.test(manifest.viewport) ||
      !/^worker-[a-f0-9]{16}\.js$/.test(manifest.worker)) {
    throw new Error('Unexpected preview runtime manifest.');
  }
  return manifest;
}

export class WebCadModelViewer {
  constructor(canvas, options) {
    this.placeholder = canvas;
    this.options = options;
    this.visible = false;
    this.enabled = false;
    this.surfaceEdges = true;
    this.finish = 'light-gold';
    this.quality = 'standard';
    this.mode = 'edges';
    this.interactionMode = 'pan';
    this.background = options.background;
    this.requests = new Map();
    this.sequence = 0;
  }

  prepare() {
    return this.preparation ??= this.initialize();
  }

  async initialize() {
    let runtime;
    try {
      this.previewManifest = await loadPreviewManifest();
      runtime = await import(new URL(this.previewManifest.viewport, runtimeDirectory).href);
    } catch (error) {
      // The source-only static distribution can still open models before the
      // optional WebCAD runtime is built.
      this.legacy = new ModelViewer3D(this.placeholder, this.options);
      this.legacy.setSurfaceEdges(this.surfaceEdges);
      this.legacy.setMetalFinish(this.legacyFinish);
      this.legacy.setVisible(this.visible);
      this.legacy.setEnabled(this.enabled);
      return;
    }
    this.runtime = runtime;
    this.host = document.createElement('div');
    this.host.className = 'webcad-model-host';
    this.host.hidden = !this.visible;
    this.placeholder.replaceWith(this.host);
    const viewport = this.viewport = new runtime.CADViewport(this.host, {
      onRenderError: error => { this.renderError = String(error); },
      onRefineDisplay: input => this.worker && !this.loading
        ? this.request('refine', input).then(res => res.result) : null,
    });
    viewport.hud.hidden = true;
    viewport.anchorMarker.hidden = true;
    viewport.anchorVisible = false;
    viewport.grid.visible = viewport.axes.visible = false;
    const canvas = viewport.renderer.domElement;
    canvas.id = this.placeholder.id;
    canvas.setAttribute('aria-label', this.placeholder.getAttribute('aria-label') ?? '3D model');
    canvas.addEventListener('dblclick', () => { if (this.enabled) this.fit(); });
    this.installZoomWindow(canvas);
    const configured = window.CAD_VIEWER_CONFIG?.webcadDisplay ?? {};
    try { runtime.setMetalMaterialRegistry(configured.materials ?? runtime.DEFAULT_METAL_CONFIG); }
    catch { runtime.setMetalMaterialRegistry(runtime.DEFAULT_METAL_CONFIG); }
    let preferences;
    try { preferences = runtime.validateDisplayPreferences(configured.lighting ?? {}); } catch { preferences = {}; }
    viewport.displayPreferences = { ...runtime.DISPLAY_DEFAULTS, ...preferences, background: this.background };
    if (Object.hasOwn(runtime.RENDER_QUALITIES, configured.quality)) this.quality = configured.quality;
    this.mode = ['edges', 'solid', 'wire', 'transparentEdges'].includes(configured.mode)
      ? configured.mode : this.surfaceEdges ? 'edges' : 'solid';
    if (Object.hasOwn(runtime.METAL_FINISHES, configured.finish)) this.finish = configured.finish;
    this.surfaceEdges = this.mode !== 'solid';
    this.setMetalFinish(Object.hasOwn(runtime.METAL_FINISHES, this.finish) ? this.finish : 'design', this.legacyFinish);
    viewport.setDisplay(this.mode);
    this.setVisible(this.visible);
    this.setEnabled(this.enabled);
    this.options.onRuntimeReady?.(this);
  }

  installZoomWindow(canvas) {
    let start;
    const rect = this.options.zoomWindow;
    const point = e => [e.offsetX, e.offsetY];
    const update = (a, b) => {
      rect.style.left = `${Math.min(a[0], b[0])}px`;
      rect.style.top = `${Math.min(a[1], b[1])}px`;
      rect.style.width = `${Math.abs(b[0] - a[0])}px`;
      rect.style.height = `${Math.abs(b[1] - a[1])}px`;
      rect.style.display = 'block';
    };
    canvas.addEventListener('pointerdown', e => {
      if (!this.enabled || this.interactionMode !== 'zoom-window' || e.button !== 0) return;
      start = point(e);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', e => { if (start) update(start, point(e)); });
    canvas.addEventListener('pointercancel', () => { start = null; rect.style.display = 'none'; });
    canvas.addEventListener('pointerup', e => {
      if (!start) return;
      const end = point(e);
      const width = Math.abs(start[0] - end[0]), height = Math.abs(start[1] - end[1]);
      const x = (start[0] + end[0]) / 2, y = (start[1] + end[1]) / 2;
      start = null;
      rect.style.display = 'none';
      if (width < 8 || height < 8) return;
      const v = this.viewport, camera = v.camera, target = v.controls.target;
      const pose = v.cameraPose();
      const projected = target.clone().project(camera);
      projected.x = 2 * x / canvas.clientWidth - 1;
      projected.y = 1 - 2 * y / canvas.clientHeight;
      const delta = projected.unproject(camera).sub(target);
      const center = target.clone().add(delta);
      v.setCamera({ ...pose, target: center.toArray(), position: camera.position.clone().add(delta).toArray() });
      this.zoomBy(Math.min(canvas.clientWidth / width, canvas.clientHeight / height) * 0.92);
      this.options.onInteractionModeChange?.('pan');
    });
  }

  request(type, input) {
    const requestId = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = Object.assign(new Error('3D import timed out.'), { retryable: type === 'open' });
        this.closeWorker(error);
      }, timeoutMs);
      this.requests.set(requestId, { resolve, reject, timer });
      try { this.worker.postMessage({ type, requestId, ...input }); }
      catch (error) { this.closeWorker(error); }
    });
  }

  startWorker() {
    this.worker = new Worker(new URL(this.previewManifest.worker, runtimeDirectory), { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      if (data.type === 'batch') {
        this.viewport.addProgressiveMesh(data.batch);
        this.progressCount++;
        this.onProgress?.({ phase: 'meshing', completed: data.batch.completed, total: data.batch.total });
        return;
      }
      const request = this.requests.get(data.requestId);
      if (!request) return;
      this.requests.delete(data.requestId);
      clearTimeout(request.timer);
      if (data.type === 'error') request.reject(Object.assign(new Error(data.message), { retryable: data.retryable }));
      else request.resolve(data);
    };
    this.worker.onerror = e => this.closeWorker(new Error(e.message || 'WebCAD worker failed.'));
    this.worker.onmessageerror = () => this.closeWorker(new Error('Could not receive WebCAD display buffers.'));
  }

  closeWorker(error = abortReason()) {
    this.worker?.terminate();
    this.worker = null;
    for (const { reject, timer } of this.requests.values()) { clearTimeout(timer); reject(error); }
    this.requests.clear();
  }

  async importModel(file, format, onProgress) {
    const abort = this.importAbort = new AbortController();
    await this.prepare();
    abort.signal.throwIfAborted();
    if (this.legacy) return this.legacy.importModel(file, format, onProgress);
    this.loading = true;
    this.onProgress = onProgress;
    this.progressCount = 0;
    this.renderError = '';
    try {
      let body;
      if (format === 'iges') {
        const { geometry } = await readModelGeometry(file, format, abort.signal, onProgress);
        const max = Object.values(geometry.dimensions).map(value => value / 2);
        body = { id: 'model', geometryType: 'rawMesh', positions: geometry.positions, normals: geometry.normals,
          indices: Uint32Array.from({ length: geometry.positions.length / 3 }, (_, index) => index),
          bounds: { max, min: max.map(value => -value) }, edges: [], faceGroups: [] };
      } else {
        this.startWorker();
        try {
          ({ body } = await this.request('open', { file, format, quality: this.quality, coarsen: 1 }));
        } catch (error) {
          if (!error.retryable || format === 'stl' || abort.signal.aborted) throw error;
          this.closeWorker();
          this.viewport.clearProgressiveMesh();
          onProgress({ phase: 'retry' });
          this.startWorker();
          ({ body } = await this.request('open', { file, format, quality: this.quality, coarsen: 4 }));
        }
      }
      abort.signal.throwIfAborted();
      this.viewport.setBodies([body]);
      this.viewport.markModel({ revision: this.sequence });
      this.viewport.view('iso');
      this.viewport.renderFrame();
      const size = body.displayDimensions ?? body.bounds.max.map((value, index) => value - body.bounds.min[index]);
      const dimensions = Object.fromEntries(['x', 'y', 'z'].map((key, i) => [key, size[i]]));
      return { format, dimensions, triangles: body.indices.length / 3, coarsened: Boolean(body.adaptiveDisplay?.heavy) };
    } catch (error) {
      if (this.importAbort === abort) {
        this.closeWorker();
        this.viewport.clearProgressiveMesh();
      }
      throw error;
    } finally {
      if (this.importAbort === abort) { this.loading = false; this.onProgress = null; }
    }
  }

  setDisplay(mode) {
    this.viewport.setDisplay(mode);
    this.mode = mode;
    this.surfaceEdges = mode !== 'solid';
  }

  setMetalFinish(key, legacyFinish) {
    this.finish = key;
    this.legacyFinish = legacyFinish;
    this.legacy?.setMetalFinish(legacyFinish);
    if (this.viewport && Object.hasOwn(this.runtime.METAL_FINISHES, key)) this.viewport.setMetalFinish(key);
  }

  setVisible(visible) {
    this.visible = visible;
    this.legacy?.setVisible(visible);
    if (this.host) {
      this.host.hidden = !visible;
      this.viewport.renderer.setAnimationLoop(visible ? timestampMs => {
        try { this.viewport.renderFrame(false, { timestampMs, frameSource: 'animation-frame' }); }
        catch (error) { this.renderError = error.message; }
      } : null);
      if (visible) this.viewport.resize();
    }
  }
  setEnabled(enabled) {
    this.enabled = enabled;
    this.legacy?.setEnabled(enabled);
    if (this.viewport) this.viewport.controls.enabled = enabled && this.interactionMode !== 'zoom-window';
  }
  setInteractionMode(mode) {
    this.interactionMode = mode;
    this.legacy?.setInteractionMode(mode);
    this.setEnabled(this.enabled);
    if (this.viewport) this.viewport.renderer.domElement.style.cursor = mode === 'zoom-window' ? 'crosshair' : 'grab';
  }
  setSurfaceEdges(visible) {
    this.surfaceEdges = Boolean(visible);
    this.legacy?.setSurfaceEdges(visible);
    if (this.viewport) this.setDisplay(visible ? 'edges' : 'solid');
    return { surfaceEdges: this.surfaceEdges, occlusion: this.occlusionDepth.available };
  }
  setBackground(color) {
    this.background = color;
    this.legacy?.setBackground(color);
    if (this.viewport) {
      this.viewport.displayPreferences.background = color;
      this.viewport.scene.background.set(color);
      this.viewport.lastFrameKey = null;
    }
  }
  resize() { this.legacy?.resize(); this.viewport?.resize(); }
  fit() { this.legacy?.fit(); if (this.viewport?.objects.size) this.viewport.fit(); }
  setView(view) { this.legacy?.setView(view); if (this.viewport?.objects.size) this.viewport.view(view); }
  zoomBy(factor) {
    this.legacy?.zoomBy(factor);
    if (!this.viewport?.objects.size || !this.enabled || !Number.isFinite(factor) || factor <= 0) return;
    const v = this.viewport, pose = v.cameraPose();
    v.setCamera({ ...pose, position: pose.position.map((point, i) => pose.target[i] + (point - pose.target[i]) / factor),
      orthographicHeightMm: pose.orthographicHeightMm && pose.orthographicHeightMm / factor });
  }
  cancelImport() {
    this.importAbort?.abort();
    this.legacy?.cancelImport();
    if (this.loading) this.closeWorker();
  }
  clear() {
    this.cancelImport();
    this.closeWorker();
    this.legacy?.clear();
    if (this.viewport) {
      this.viewport.setBodies([]);
      this.viewport.modelContext = null;
    }
  }
  get yaw() { return this.viewport?.controls.getAzimuthalAngle() ?? this.legacy?.yaw; }
  get pitch() { return this.viewport?.controls.getPolarAngle() ?? this.legacy?.pitch; }
  get distance() { return this.viewport?.controls.getDistance() ?? this.legacy?.distance; }
  get occlusionDepth() { return this.viewport ? { available: true } : this.legacy?.occlusionDepth ?? { available: false }; }
  get displayState() {
    if (!this.viewport) return null;
    return { ...this.viewport.displayState(), finish: this.finish, quality: this.quality, mode: this.mode,
      batches: this.progressCount, assets: this.viewport.metals.environment && this.viewport.metals.atlas ? 'ready' : 'loading',
      error: this.renderError || this.viewport.displayError || null };
  }
}
