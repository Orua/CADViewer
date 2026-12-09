// Standalone snapshot generated from WebCAD src/mesh/stl-display-normals.js by scripts/build-webcad-runtime.mjs.
import { classifyCylinderFaces, detectStlCylinders, writeCylinderNormal } from './stl-cylinder-normals.js?v=2e47ec6b5bb76679';

const creaseCosine = Math.cos(34 * Math.PI / 180);

const nextCorner = corner => corner % 3 === 2 ? corner - 2 : corner + 1;
const faceStart = corner => corner - corner % 3;

function faceKey(a, b, c) {
  const low = Math.min(a, b, c), high = Math.max(a, b, c);
  return `${low},${a + b + c - low - high},${high}`;
}

function cornerAt(indices, start, vertex) {
  if (indices[start] === vertex) return start;
  return indices[start + 1] === vertex ? start + 1 : start + 2;
}

function indexCorners(positions) {
  const vertexByPosition = new Map();
  const indices = new Uint32Array(positions.length / 3);
  const indexed = new Float32Array(positions.length);
  for (let corner = 0; corner < indices.length; corner++) {
    const at = corner * 3;
    const x = positions[at], y = positions[at + 1], z = positions[at + 2];
    const key = `${x},${y},${z}`;
    let vertex = vertexByPosition.get(key);
    if (vertex === undefined) {
      vertex = vertexByPosition.size;
      indexed[vertex * 3] = x;
      indexed[vertex * 3 + 1] = y;
      indexed[vertex * 3 + 2] = z;
      vertexByPosition.set(key, vertex);
    }
    indices[corner] = vertex;
  }
  return { positions: indexed.subarray(0, vertexByPosition.size * 3), indices };
}

function rootOf(parents, corner) {
  while (parents[corner] !== corner) {
    parents[corner] = parents[parents[corner]];
    corner = parents[corner];
  }
  return corner;
}

function cornerAngle(positions, indices, corner, doubleArea) {
  const at = indices[corner] * 3;
  const a = indices[nextCorner(corner)] * 3;
  const b = indices[nextCorner(nextCorner(corner))] * 3;
  const dot = (positions[a] - positions[at]) * (positions[b] - positions[at]) +
    (positions[a + 1] - positions[at + 1]) * (positions[b + 1] - positions[at + 1]) +
    (positions[a + 2] - positions[at + 2]) * (positions[b + 2] - positions[at + 2]);
  return Math.atan2(doubleArea, dot);
}

// Each smooth fan gets its own display vertex. STL triangle order, coordinates
// and winding stay intact, even where the source has duplicate or open faces.
export function buildStlDisplayMesh(positions, indices, {
  displayPatches, flipReversed = true, cylinders, displacement = 0,
} = {}) {
  if (!indices) ({ positions, indices } = indexCorners(positions));
  const cornerCount = indices.length;
  const vertexCount = positions.length / 3;
  const faceNormals = new Float32Array(cornerCount);
  const doubleAreas = new Float64Array(cornerCount / 3);
  const representative = new Uint32Array(cornerCount / 3);
  const faceByVertices = new Map();
  const firstOnEdge = new Map();
  const partner = new Int32Array(cornerCount).fill(-1);

  for (let start = 0; start < cornerCount; start += 3) {
    const a = indices[start], b = indices[start + 1], c = indices[start + 2];
    const key = faceKey(a, b, c);
    const previous = faceByVertices.get(key);
    representative[start / 3] = previous ?? start;
    // Coincident copies must not contribute extra votes to a smooth fan.
    if (previous !== undefined) continue;
    faceByVertices.set(key, start);
    const p = a * 3, q = b * 3, r = c * 3;
    const ux = positions[q] - positions[p], uy = positions[q + 1] - positions[p + 1], uz = positions[q + 2] - positions[p + 2];
    const vx = positions[r] - positions[p], vy = positions[r + 1] - positions[p + 1], vz = positions[r + 2] - positions[p + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const length = Math.hypot(x, y, z);
    if (!length) continue;
    doubleAreas[start / 3] = length;
    faceNormals[start] = x / length;
    faceNormals[start + 1] = y / length;
    faceNormals[start + 2] = z / length;
    for (let corner = start; corner < start + 3; corner++) {
      const from = indices[corner], to = indices[nextCorner(corner)];
      const edge = Math.min(from, to) * vertexCount + Math.max(from, to);
      const first = firstOnEdge.get(edge);
      if (first === undefined) firstOnEdge.set(edge, corner);
      else if (first >= 0) {
        if (partner[first] === -1) partner[first] = corner;
        else firstOnEdge.set(edge, -1);
      }
    }
  }

  const mesh = { positions, indices, faceNormals, doubleAreas };
  const cylinderFits = cylinders ?? detectStlCylinders(mesh, firstOnEdge.values(), partner);
  const cylinderFaces = classifyCylinderFaces(mesh, cylinderFits, displacement);
  const parents = Uint32Array.from(indices, (_, corner) => corner);
  for (const first of firstOnEdge.values()) {
    if (first < 0 || partner[first] < 0) continue;
    const second = partner[first];
    const firstEnd = nextCorner(first), secondEnd = nextCorner(second);
    if (indices[first] !== indices[secondEnd] || indices[firstEnd] !== indices[second]) continue;
    const a = faceStart(first), b = faceStart(second);
    if (cylinderFaces && cylinderFaces[a / 3] !== cylinderFaces[b / 3]) continue;
    const cosine = faceNormals[a] * faceNormals[b] +
      faceNormals[a + 1] * faceNormals[b + 1] + faceNormals[a + 2] * faceNormals[b + 2];
    if (cosine < creaseCosine) continue;
    parents[rootOf(parents, first)] = rootOf(parents, secondEnd);
    parents[rootOf(parents, firstEnd)] = rootOf(parents, second);
  }
  firstOnEdge.clear();

  const sums = new Float32Array(cornerCount * 3);
  for (let start = 0; start < cornerCount; start += 3) {
    const doubleArea = doubleAreas[start / 3];
    if (!doubleArea || cylinderFaces?.[start / 3]) continue;
    for (let corner = start; corner < start + 3; corner++) {
      const at = rootOf(parents, corner) * 3;
      const weight = cornerAngle(positions, indices, corner, doubleArea);
      sums[at] += faceNormals[start] * weight;
      sums[at + 1] += faceNormals[start + 1] * weight;
      sums[at + 2] += faceNormals[start + 2] * weight;
    }
  }

  // A fan folded through more than a hemisphere has no usable shared normal.
  const folded = new Uint8Array(cornerCount);
  for (let corner = 0; corner < cornerCount; corner++) {
    const start = faceStart(corner);
    if (!doubleAreas[start / 3] || cylinderFaces?.[start / 3]) continue;
    const root = rootOf(parents, corner), at = root * 3;
    const dot = sums[at] * faceNormals[start] + sums[at + 1] * faceNormals[start + 1] +
      sums[at + 2] * faceNormals[start + 2];
    if (dot < 1e-8) folded[root] = 1;
  }

  const displayPositions = new Float32Array(cornerCount * 3);
  const displayNormals = new Float32Array(cornerCount * 3);
  const groupVertices = new Uint32Array(cornerCount);
  let reversedVertices, displayVertexCount = 0;
  function displayCorner(corner, reversed) {
    const root = rootOf(parents, corner);
    const split = folded[root];
    const group = split ? corner : root;
    // The double-sided renderer flips back-face normals again for lighting.
    if (reversed && !reversedVertices) reversedVertices = new Uint32Array(cornerCount);
    const vertices = reversed ? reversedVertices : groupVertices;
    if (vertices[group]) return vertices[group] - 1;
    const vertex = displayVertexCount++;
    vertices[group] = vertex + 1;
    const at = vertex * 3, source = indices[corner] * 3, sum = root * 3;
    displayPositions[at] = positions[source];
    displayPositions[at + 1] = positions[source + 1];
    displayPositions[at + 2] = positions[source + 2];
    const start = faceStart(corner), sign = reversed ? -1 : 1;
    const cylinder = cylinderFaces?.[start / 3];
    if (cylinder) {
      writeCylinderNormal(cylinderFits[Math.abs(cylinder) - 1], positions, source,
        displayNormals, at, sign * Math.sign(cylinder));
      return vertex;
    }
    const length = split ? 0 : Math.hypot(sums[sum], sums[sum + 1], sums[sum + 2]);
    for (let axis = 0; axis < 3; axis++) {
      const normal = length ? sums[sum + axis] / length :
        doubleAreas[start / 3] ? faceNormals[start + axis] : Number(axis === 2);
      displayNormals[at + axis] = normal * sign;
    }
    return vertex;
  }

  function writeTriangle(target, offset, start, a, b, c) {
    const first = cornerAt(indices, start, a);
    const reversed = flipReversed && indices[nextCorner(first)] !== b;
    target[offset] = displayCorner(first, reversed);
    target[offset + 1] = displayCorner(cornerAt(indices, start, b), reversed);
    target[offset + 2] = displayCorner(cornerAt(indices, start, c), reversed);
  }

  const displayIndices = new Uint32Array(cornerCount);
  for (let start = 0; start < cornerCount; start += 3) {
    writeTriangle(displayIndices, start, representative[start / 3], indices[start], indices[start + 1], indices[start + 2]);
  }
  const patches = displayPatches?.map(patch => {
    const patchIndices = new Uint32Array(patch.indices.length);
    for (let start = 0; start < patchIndices.length; start += 3) {
      const a = patch.indices[start], b = patch.indices[start + 1], c = patch.indices[start + 2];
      writeTriangle(patchIndices, start, faceByVertices.get(faceKey(a, b, c)), a, b, c);
    }
    return { ...patch, indices: patchIndices };
  });
  faceByVertices.clear();
  for (const patch of patches ?? []) {
    patch.lods = patch.lods.map(lod => {
      const split = buildStlDisplayMesh(lod.positions, lod.indices, {
        cylinders: cylinderFits, displacement: lod.maxDisplacementMm,
      });
      return { ...lod, positions: split.positions, normals: split.normals, indices: split.indices };
    });
  }
  return {
    positions: displayPositions.slice(0, displayVertexCount * 3),
    normals: displayNormals.slice(0, displayVertexCount * 3),
    indices: displayIndices,
    displayPatches: patches,
  };
}
