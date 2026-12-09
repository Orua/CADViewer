import assert from 'node:assert/strict';
import test from 'node:test';
import { parseStl } from '../cad-viewer/model-geometry.js';
import { buildStlDisplayMesh } from '../cad-viewer/stl-display-normals.js';

const vertices = Float32Array.of(
  0, 0, 0,
  1, 0, 0,
  0, 1, 0,
  0, -1, 0.2,
  0, 0, 1,
  -1, 0, 0,
  -0.5, -1, 0.1,
);
const roundedAndSharp = Uint32Array.of(0, 1, 2, 1, 0, 3, 0, 2, 4);

function corners(values, indices) {
  return Array.from(indices).flatMap(index => Array.from(values.subarray(index * 3, index * 3 + 3)));
}

function normalAt(mesh, corner) {
  const at = mesh.indices[corner] * 3;
  return Array.from(mesh.normals.subarray(at, at + 3));
}

test('STL normals smooth an oriented fan and split sharp edges or point contacts', () => {
  const indices = Uint32Array.of(...roundedAndSharp, 0, 5, 6);
  const mesh = buildStlDisplayMesh(vertices, indices);
  assert.deepEqual(corners(mesh.positions, mesh.indices), corners(vertices, indices));
  assert.equal(mesh.indices[0], mesh.indices[4]);
  assert.equal(mesh.indices[1], mesh.indices[3]);
  assert.ok(normalAt(mesh, 0)[1] > 0.05);
  assert.notEqual(mesh.indices[0], mesh.indices[6]);
  assert.deepEqual(normalAt(mesh, 6), [1, 0, 0]);
  assert.notEqual(mesh.indices[0], mesh.indices[9]);
});

test('overlapping copies share a visible normal and a zero-area face leaves the fan intact', () => {
  const input = Uint32Array.of(...roundedAndSharp, 2, 0, 1, 1, 0, 2, 0, 1, 1);
  const clean = buildStlDisplayMesh(vertices, roundedAndSharp);
  const mesh = buildStlDisplayMesh(vertices, input);
  assert.deepEqual(corners(mesh.positions, mesh.indices), corners(vertices, input));
  assert.deepEqual(normalAt(mesh, 0), normalAt(clean, 0));
  assert.equal(mesh.indices[0], mesh.indices[10]);
  assert.notEqual(mesh.indices[0], mesh.indices[13]);
  assert.ok(normalAt(mesh, 13).every((v, axis) => Math.abs(v + normalAt(mesh, 0)[axis]) < 1e-7));
  assert.ok(mesh.normals.every(Number.isFinite));
});

test('a third distinct face makes the common edge a shading boundary', () => {
  const indices = Uint32Array.of(0, 1, 2, 1, 0, 3, 1, 0, 6);
  const mesh = buildStlDisplayMesh(vertices, indices);
  assert.notEqual(mesh.indices[0], mesh.indices[4]);
  assert.notEqual(mesh.indices[4], mesh.indices[7]);
  assert.deepEqual(normalAt(mesh, 0), [0, 0, 1]);
});

test('large mesh patches retain their triangle positions and carry the split LOD normals', () => {
  const displayPatches = [{
    indices: Uint32Array.of(1, 0, 3, 0, 2, 4),
    lods: [{ positions: vertices, indices: roundedAndSharp, maxDisplacementMm: 0.02 }],
  }];
  const mesh = buildStlDisplayMesh(vertices, roundedAndSharp, { displayPatches });
  const [patch] = mesh.displayPatches;
  assert.deepEqual(corners(mesh.positions, patch.indices), corners(vertices, displayPatches[0].indices));
  const [lod] = patch.lods;
  assert.equal(lod.maxDisplacementMm, 0.02);
  assert.deepEqual(corners(lod.positions, lod.indices), corners(vertices, roundedAndSharp));
  assert.deepEqual(normalAt(lod, 6), [1, 0, 0]);
  assert.ok(normalAt(lod, 0)[1] > 0.05);
});

test('binary and ASCII STL use geometric facets for the same legacy shading', () => {
  const flat = corners(vertices, roundedAndSharp);
  const faceCount = flat.length / 9;
  const buffer = new ArrayBuffer(84 + faceCount * 50);
  const view = new DataView(buffer);
  view.setUint32(80, faceCount, true);
  let ascii = 'solid fixture\n';
  for (let face = 0; face < faceCount; face++) {
    const offset = 84 + face * 50;
    view.setFloat32(offset + 8, -1, true);
    ascii += 'facet normal 0 0 -1\nouter loop\n';
    for (let i = 0; i < 9; i++) view.setFloat32(offset + 12 + 4 * i, flat[face * 9 + i], true);
    for (let vertex = 0; vertex < 3; vertex++) {
      const start = face * 9 + vertex * 3;
      ascii += `vertex ${flat.slice(start, start + 3).join(' ')}\n`;
    }
    ascii += 'endloop\nendfacet\n';
  }
  const binary = parseStl(buffer);
  const text = parseStl(new TextEncoder().encode(ascii + 'endsolid fixture').buffer);
  assert.equal(binary.triangles, faceCount);
  assert.deepEqual(binary.positions, text.positions);
  assert.deepEqual(binary.normals, text.normals);
  assert.ok(binary.normals[2] > 0.9);
  assert.ok(binary.normals[1] > 0.05);
});
