import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStlDisplayMesh } from '../cad-viewer/stl-display-normals.js';

const origin = [3.5, -7.25, 10];
const axis = [1 / 3, 2 / 3, 2 / 3];
const u = [0, Math.SQRT1_2, -Math.SQRT1_2];
const v = [-4, 1, 1].map(value => value * Math.SQRT1_2 / 3);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function cylinder({ segments = 48, sweep = Math.PI * 2, topRadius = 5, closed = true, inward = false } = {}) {
  const points = [], sides = [], caps = [];
  const ringSize = closed ? segments : segments + 1;
  const radial = theta => u.map((value, i) => value * Math.cos(theta) + v[i] * Math.sin(theta));
  for (const [height, radius] of [[0, 5], [4, topRadius]]) {
    for (let i = 0; i < ringSize; i++) {
      const theta = i * sweep / segments + (i % 2 === 1 && i < segments ? 0.018 : 0);
      points.push(...radial(theta).map((value, j) => origin[j] + height * axis[j] + radius * value));
    }
  }
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % ringSize;
    if (inward) sides.push(i, j + ringSize, j, i, i + ringSize, j + ringSize);
    else sides.push(i, j, j + ringSize, i, j + ringSize, i + ringSize);
  }
  if (closed) {
    points.push(...origin, ...origin.map((value, i) => value + 4 * axis[i]));
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % ringSize;
      caps.push(2 * ringSize, j, i, 2 * ringSize + 1, i + ringSize, j + ringSize);
    }
  }
  return {
    positions: Float32Array.from(points),
    indices: Uint32Array.of(...sides, ...caps),
    sideCornerCount: sides.length,
  };
}

const pointAt = (positions, vertex) => Array.from(positions.subarray(vertex * 3, vertex * 3 + 3));
const normalAt = (mesh, corner) => pointAt(mesh.normals, mesh.indices[corner]);
const closeTo = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 2e-5);

function expectedRadial(point, sign = 1) {
  const fromAxis = point.map((value, i) => value - origin[i]);
  const height = dot(fromAxis, axis);
  const radial = fromAxis.map((value, i) => value - height * axis[i]);
  const length = Math.hypot(...radial);
  return radial.map(value => sign * value / length);
}

test('a tilted STL cylinder gets radial normals and retains its exact triangles and cap creases', () => {
  const source = cylinder();
  const mesh = buildStlDisplayMesh(source.positions, source.indices);
  assert.equal(mesh.indices.length, source.indices.length);
  for (let corner = 0; corner < mesh.indices.length; corner++) {
    const point = pointAt(source.positions, source.indices[corner]);
    assert.deepEqual(pointAt(mesh.positions, mesh.indices[corner]), point);
    const normal = normalAt(mesh, corner);
    if (corner < source.sideCornerCount) assert.ok(closeTo(normal, expectedRadial(point)));
    else {
      const capNormal = (corner - source.sideCornerCount) % 6 < 3 ? axis.map(value => -value) : axis;
      assert.ok(closeTo(normal, capNormal));
    }
  }
  assert.notEqual(mesh.indices[0], mesh.indices[source.sideCornerCount + 2]);
});

test('an inward-facing open cylindrical wall uses the signed radial normal', () => {
  const source = cylinder({ segments: 21, sweep: Math.PI / 2, closed: false, inward: true });
  const mesh = buildStlDisplayMesh(source.positions, source.indices);
  for (let corner = 0; corner < mesh.indices.length; corner++) {
    const point = pointAt(source.positions, source.indices[corner]);
    assert.ok(closeTo(normalAt(mesh, corner), expectedRadial(point, -1)));
  }
});

test('a coarse prism keeps its facet normal and a tapered wall keeps its slope', () => {
  const prism = cylinder({ segments: 8 });
  const facets = buildStlDisplayMesh(prism.positions, prism.indices);
  assert.ok(closeTo(normalAt(facets, 0), normalAt(facets, 1)));
  assert.ok(!closeTo(normalAt(facets, 0), expectedRadial(pointAt(prism.positions, 0))));

  const cone = cylinder({ topRadius: 5.2 });
  const tapered = buildStlDisplayMesh(cone.positions, cone.indices);
  for (let corner = 0; corner < cone.sideCornerCount; corner++) {
    assert.ok(dot(normalAt(tapered, corner), axis) < -0.03);
  }
});

test('a short LOD patch inherits the full cylinder even with quantized vertices', () => {
  const source = cylinder();
  const patchIndices = source.indices.slice(0, 12);
  const positions = Float32Array.from(source.positions, value => Math.round(value / 0.015) * 0.015);
  const displayPatches = [{
    indices: patchIndices,
    lods: [{ positions, indices: patchIndices, maxDisplacementMm: 0.015 }],
  }];
  const mesh = buildStlDisplayMesh(source.positions, source.indices, { displayPatches });
  const [lod] = mesh.displayPatches[0].lods;
  for (let corner = 0; corner < lod.indices.length; corner++) {
    const point = pointAt(positions, patchIndices[corner]);
    assert.deepEqual(pointAt(lod.positions, lod.indices[corner]), point);
    assert.ok(closeTo(normalAt(lod, corner), expectedRadial(point)));
  }
});
