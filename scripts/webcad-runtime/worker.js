import init from './replicad_single.js';
import { initWithCompressedWasm } from './gzip-wasm.mjs';
import * as cad from 'replicad';
import { displayComplexity, isWasmMemoryError, meshFacesProgressively, recoverMissingFaces, canMeshTrimmedBodyTogether } from '../src/modeling/io/display-budget.js';
import { displayEdges, displayMetadata, isPlanarPolygon, refineExactDisplay } from '../src/modeling/io/adaptive-display.js';
import { EXACT_DISPLAY } from '../src/viewport/exact-display-policy.js';
import { renderQuality } from '../src/render-quality.js';
import { MeshShape } from '../src/mesh/mesh-shape.js';
import { decodeBinarySTL } from '../src/mesh/stl-source.js';
import { buildStlDisplayMesh } from './stl-display-normals.js';

let shape, engine, sourceBytes, version = 0, coarsen = 1;
const release = shapes => shapes.forEach(item => item.delete());
const kernel = async () => {
  if (engine) return engine;
  const options = { locateFile: path => new URL(path, self.location.href).href };
  const oc = await initWithCompressedWasm(init, options, options.locateFile(__CADVIEWER_GZIP_WASM__));
  cad.setOC(oc);
  engine = { oc, shapes: new Map(), renderCache: new Map() };
  return engine;
};
function send(message, transfers = []) { self.postMessage(message, transfers); }

function exactBody(quality) {
  const { oc } = engine;
  const faces = shape.faces;
  const edges = shape.edges;
  try {
    const requested = renderQuality(quality);
    const budget = displayComplexity(shape, faces, oc, { sourceBytes, coarsen, requested });
    const adaptive = budget.adaptive;
    const settings = budget.heavy || budget.totalPoles >= 4096
      ? { tolerance: budget.tolerance, angularTolerance: budget.angularTolerance }
      : adaptive ? { tolerance: EXACT_DISPLAY.initialTolerance, angularTolerance: EXACT_DISPLAY.initialAngle } : requested;
    let mesh;
    if (adaptive && canMeshTrimmedBodyTogether(budget, faces)) {
      try {
        const candidate = shape.mesh(settings);
        const covered = new Set(candidate.faceGroups.filter(group => group.count > 0).map(group => group.faceId));
        if (faces.every(face => covered.has(face.hashCode))) mesh = candidate;
      } catch (error) { if (isWasmMemoryError(error)) throw error; }
    }
    const shared = Boolean(mesh);
    mesh ??= adaptive ? meshFacesProgressively(faces, settings, batch => {
      if (batch.indices.length) send({ type: 'batch', batch }, [batch.positions.buffer, batch.normals.buffer, batch.indices.buffer]);
    }, oc) : shape.mesh(settings);
    mesh = recoverMissingFaces(mesh, faces, settings);
    if (!mesh.triangles.length) throw new Error('No display triangles in the model.');
    const faceIds = new Map(faces.map((face, index) => [face.hashCode, index]));
    const positions = new Float32Array(mesh.vertices);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const axis = i % 3;
      min[axis] = Math.min(min[axis], positions[i]);
      max[axis] = Math.max(max[axis], positions[i]);
    }
    const body = {
      id: 'model', renderVersion: ++version, ...displayMetadata(shape, faces, edges, oc),
      positions, normals: new Float32Array(mesh.normals), indices: new Uint32Array(mesh.triangles),
      displayDimensions: max.map((value, axis) => value - min[axis]),
      edges: displayEdges(edges, settings.tolerance, oc),
      faceGroups: mesh.faceGroups.map(group => {
        const faceId = faceIds.get(group.faceId);
        return { ...group, faceId, exactPolygon: isPlanarPolygon(faces[faceId]) };
      }),
      adaptiveDisplay: adaptive && !shared ? {
        initialTolerance: settings.tolerance, requestedQuality: quality, source: 'exact-brep',
        heavy: budget.heavy, heavyFaceIds: [...budget.heavyFaces],
      } : undefined,
    };
    engine.renderCache.set('model', { body: { adaptiveDisplay: body.adaptiveDisplay, renderVersion: body.renderVersion } });
    return body;
  } finally { release(faces); release(edges); }
}
function sendBody(requestId, body) {
  const transfers = [body.positions.buffer, body.indices.buffer];
  if (body.normals?.length) transfers.push(body.normals.buffer);
  for (const patch of body.displayPatches ?? []) {
    transfers.push(patch.indices.buffer);
    for (const lod of patch.lods) {
      transfers.push(lod.positions.buffer, lod.indices.buffer, lod.normals.buffer);
    }
  }
  send({ type: 'body', requestId, body }, transfers);
}
self.onmessage = async ({ data }) => {
  const { requestId, type, file, format, quality } = data;
  try {
    if (type === 'open' && format === 'stl') {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mesh = decodeBinarySTL(bytes, 'mm');
      const stl = new MeshShape(mesh, { units: 'mm', sourceFormat: 'stl', report: mesh.report });
      const body = stl.describe({ id: 'model', name: file.name });
      const display = buildStlDisplayMesh(body.positions, body.indices, { displayPatches: body.displayPatches });
      sendBody(requestId, {
        ...body,
        ...display,
        meshReport: { ...body.meshReport, displayVertexCount: display.positions.length / 3 },
      });
    } else if (type === 'open') {
      await kernel();
      sourceBytes = file.size;
      coarsen = data.coarsen;
      shape = format === 'step' ? await cad.importSTEP(file) : cad.deserializeShape(await file.text());
      engine.shapes.set('model', shape);
      sendBody(requestId, exactBody(quality));
    } else if (type === 'refine') {
      const result = refineExactDisplay(engine, data);
      send({ type: 'refine', requestId, result }, result.patches.flatMap(patch => patch.limited ? [] : [
        patch.positions.buffer, patch.normals.buffer, patch.indices.buffer,
      ]));
    }
  } catch (error) {
    send({ type: 'error', requestId, message: error?.message || String(error), retryable: isWasmMemoryError(error) });
  }
};
