// Standalone snapshot generated from WebCAD src/mesh/stl-cylinder-normals.js by scripts/build-webcad-runtime.mjs.
const radians = Math.PI / 180;
const minBendCosine = Math.cos(14 * radians);
const maxBendCosine = Math.cos(0.35 * radians);
const maxChordRatio = 2 * Math.sin(7 * radians);
const radialCosine = Math.cos(12 * radians);
const minAngularBins = 8;
const maxFittedDirections = 5;
const maxCircleProposals = 24;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = v => {
  const length = Math.hypot(...v);
  return v.map(value => value / length);
};
const dotAt = (values, at, v) => values[at] * v[0] + values[at + 1] * v[1] + values[at + 2] * v[2];

function modelSpan(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis], positions[i]);
    max[axis] = Math.max(max[axis], positions[i]);
  }
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

function project(positions, { axis, u, v }) {
  const result = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    result[i] = dotAt(positions, i, u);
    result[i + 1] = dotAt(positions, i, v);
    result[i + 2] = dotAt(positions, i, axis);
  }
  return result;
}

function candidateFrames({ positions, indices, faceNormals }, edges, partner, span) {
  const votes = new Map();
  for (const first of edges) {
    if (first < 0 || partner[first] < 0) continue;
    const second = partner[first], a = first - first % 3, b = second - second % 3;
    const cosine = Math.abs(faceNormals[a] * faceNormals[b] +
      faceNormals[a + 1] * faceNormals[b + 1] + faceNormals[a + 2] * faceNormals[b + 2]);
    if (cosine < minBendCosine || cosine > maxBendCosine) continue;
    const start = indices[first] * 3;
    const end = indices[first % 3 === 2 ? first - 2 : first + 1] * 3;
    const edge = [positions[end] - positions[start], positions[end + 1] - positions[start + 1],
      positions[end + 2] - positions[start + 2]];
    const length = Math.hypot(...edge);
    if (length < span * 1e-5) continue;
    const direction = edge.map(value => value / length);
    const dominant = direction.find(value => Math.abs(value) > 0.5);
    const oriented = dominant < 0 ? direction.map(value => -value) : direction;
    const key = oriented.map(value => Math.round(value * 500)).join(',');
    let vote = votes.get(key);
    if (!vote) {
      vote = { direction: oriented, count: 0, length: 0, score: 0 };
      votes.set(key, vote);
    }
    vote.count++;
    vote.score += length;
    if (length > vote.length) {
      vote.direction = oriented;
      vote.length = length;
    }
  }
  const axes = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  const ranked = [...votes.values()].filter(vote => vote.count >= 3).sort((a, b) => b.score - a.score);
  for (const { direction } of ranked) {
    if (axes.length >= 3 + maxFittedDirections) break;
    if (axes.some(axis => Math.abs(dot(axis, direction)) > 0.999999995)) continue;
    axes.push(direction);
  }
  return axes.map(axis => {
    const basis = Math.abs(axis[2]) < 0.8 ? [0, 0, 1] : [1, 0, 0];
    const u = unit(cross(basis, axis));
    return { axis, u, v: cross(axis, u) };
  });
}

function squaredChord(projected, a, b) {
  return (projected[a] - projected[b]) ** 2 + (projected[a + 1] - projected[b + 1]) ** 2;
}

function projectedChords(mesh, projected, axis, cell) {
  const { indices, faceNormals, doubleAreas } = mesh;
  const nodes = new Map();
  function storeRay(a, b, length) {
    const x = projected[a], y = projected[a + 1], endX = projected[b], endY = projected[b + 1];
    const dx = (endX - x) / length, dy = (endY - y) / length;
    const key = `${Math.round(x / cell)},${Math.round(y / cell)}`;
    let rays = nodes.get(key);
    if (!rays) {
      rays = new Map();
      nodes.set(key, rays);
    }
    const bearing = Math.round(Math.atan2(dy, dx) / radians);
    const existing = rays.get(bearing);
    if (!existing || length > existing.length) {
      rays.set(bearing, { x, y, endX, endY, dx, dy, length });
    }
  }
  for (let start = 0; start < indices.length; start += 3) {
    if (!doubleAreas[start / 3] || Math.abs(dotAt(faceNormals, start, axis)) > 0.1) continue;
    const a = indices[start] * 3, b = indices[start + 1] * 3, c = indices[start + 2] * 3;
    const ab = squaredChord(projected, a, b), bc = squaredChord(projected, b, c);
    const ca = squaredChord(projected, c, a);
    let first = a, second = b, longest = ab;
    if (bc > longest) { first = b; second = c; longest = bc; }
    if (ca > longest) { first = c; second = a; longest = ca; }
    const length = Math.sqrt(longest);
    if (length < cell * 2) continue;
    storeRay(first, second, length);
    storeRay(second, first, length);
  }
  return nodes;
}

function addCircleSample(group, x, y) {
  const u = (x - group.x) / group.radius, v = (y - group.y) / group.radius;
  const squared = u * u + v * v;
  group.count++;
  group.u += u;
  group.v += v;
  group.uu += u * u;
  group.uv += u * v;
  group.vv += v * v;
  group.squared += squared;
  group.uSquared += u * squared;
  group.vSquared += v * squared;
}

function refitCircle(group) {
  const { count, u, v, uu, uv, vv, squared, uSquared, vSquared } = group;
  const xx = uu - u * u / count, xy = uv - u * v / count, yy = vv - v * v / count;
  const determinant = xx * yy - xy * xy;
  if (determinant < 1e-9 * count * count) return null;
  const bx = (uSquared - u * squared / count) / 2, by = (vSquared - v * squared / count) / 2;
  const dx = (bx * yy - by * xy) / determinant, dy = (by * xx - bx * xy) / determinant;
  const radius = Math.sqrt((squared - 2 * (dx * u + dy * v)) / count + dx * dx + dy * dy) * group.radius;
  if (!(radius > 0)) return null;
  return { x: group.x + dx * group.radius, y: group.y + dy * group.radius, radius };
}

function proposeCircles(nodes, span, cell) {
  const groups = new Map();
  for (const node of nodes.values()) {
    const rays = [...node.values()];
    for (let i = 0; i < rays.length; i++) {
      const a = rays[i];
      for (let j = i + 1; j < rays.length; j++) {
        const b = rays[j], bend = -(a.dx * b.dx + a.dy * b.dy);
        if (bend < minBendCosine || bend > maxBendCosine) continue;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        const ux = a.endX - x, uy = a.endY - y, vx = b.endX - x, vy = b.endY - y;
        const determinant = 2 * (ux * vy - uy * vx);
        if (Math.abs(determinant) < a.length * b.length * 1e-4) continue;
        const uu = ux * ux + uy * uy, vv = vx * vx + vy * vy;
        const cx = (uu * vy - vv * uy) / determinant, cy = (vv * ux - uu * vx) / determinant;
        const radius = Math.hypot(cx, cy);
        if (radius < cell * 4 || radius > span * 2) continue;
        const band = Math.round(Math.log2(radius) * 8);
        const bin = (2 ** (band / 8)) * 0.005;
        const key = [band, Math.round(radius / bin), Math.round((x + cx) / bin), Math.round((y + cy) / bin)].join(',');
        let group = groups.get(key);
        if (!group) {
          group = { x: x + cx, y: y + cy, radius, count: 0, u: 0, v: 0, uu: 0, uv: 0, vv: 0,
            squared: 0, uSquared: 0, vSquared: 0 };
          groups.set(key, group);
        }
        addCircleSample(group, x, y);
        addCircleSample(group, a.endX, a.endY);
        addCircleSample(group, b.endX, b.endY);
      }
    }
  }
  return [...groups.values()].filter(group => group.count >= 9).sort((a, b) => b.count - a.count)
    .slice(0, maxCircleProposals).map(refitCircle).filter(Boolean);
}

function scanWallFaces(mesh, projected, cylinder, displacement, visit) {
  const { indices, faceNormals, doubleAreas } = mesh;
  const { frame, x, y, radius, tolerance, low, high } = cylinder;
  const slack = Math.min(displacement, radius * 0.025);
  const minRadius = radius - tolerance - slack, maxRadius = radius + tolerance + slack;
  const longest = (radius * maxChordRatio + slack * 2) ** 2;
  for (let start = 0; start < indices.length; start += 3) {
    const face = start / 3;
    if (!doubleAreas[face] || Math.abs(dotAt(faceNormals, start, frame.axis)) > (slack ? 0.16 : 0.1)) continue;
    const a = indices[start] * 3, b = indices[start + 1] * 3, c = indices[start + 2] * 3;
    const ax = projected[a] - x, ay = projected[a + 1] - y;
    const ar = Math.hypot(ax, ay);
    if (ar < minRadius || ar > maxRadius) continue;
    const bx = projected[b] - x, by = projected[b + 1] - y;
    const br = Math.hypot(bx, by);
    if (br < minRadius || br > maxRadius) continue;
    const cx = projected[c] - x, cy = projected[c + 1] - y;
    const cr = Math.hypot(cx, cy);
    if (cr < minRadius || cr > maxRadius) continue;
    const bottom = Math.min(projected[a + 2], projected[b + 2], projected[c + 2]);
    const top = Math.max(projected[a + 2], projected[b + 2], projected[c + 2]);
    if (bottom < low - slack - tolerance || top > high + slack + tolerance) continue;
    if (squaredChord(projected, a, b) > longest || squaredChord(projected, b, c) > longest ||
        squaredChord(projected, c, a) > longest) continue;
    const rx = ax + bx + cx, ry = ay + by + cy;
    const direction = (rx * dotAt(faceNormals, start, frame.u) + ry * dotAt(faceNormals, start, frame.v)) /
      Math.hypot(rx, ry);
    if (Math.abs(direction) < radialCosine) continue;
    const error = Math.max(Math.abs(ar - radius), Math.abs(br - radius), Math.abs(cr - radius));
    visit(face, Math.sign(direction), error, Math.atan2(ry, rx), bottom, top);
  }
}

// Project the near-axial facets. Projected chords can still join when the mesh
// has a split or partly overlapping vertical seam.
export function detectStlCylinders(mesh, edges, partner) {
  if (mesh.doubleAreas.length < minAngularBins) return [];
  const span = modelSpan(mesh.positions);
  if (!(span > 0)) return [];
  const cell = span * 1.5e-5, cylinders = [];
  for (const frame of candidateFrames(mesh, edges, partner, span)) {
    const projected = project(mesh.positions, frame);
    const proposals = proposeCircles(projectedChords(mesh, projected, frame.axis, cell), span, cell);
    const accepted = [];
    for (const fit of proposals) {
      const tolerance = Math.max(fit.radius * 5e-5, Math.min(cell / 8, fit.radius * 2e-4));
      if (accepted.some(other => Math.abs(fit.radius - other.radius) < tolerance * 2 &&
          Math.hypot(fit.x - other.x, fit.y - other.y) < tolerance * 2)) continue;
      const cylinder = { ...fit, frame, tolerance, low: -Infinity, high: Infinity };
      const bins = new Set();
      let low = Infinity, high = -Infinity;
      scanWallFaces(mesh, projected, cylinder, 0, (_face, _sign, _error, angle, bottom, top) => {
        bins.add(Math.floor(angle / (5 * radians)));
        low = Math.min(low, bottom);
        high = Math.max(high, top);
      });
      if (bins.size >= minAngularBins && high - low > Math.max(fit.radius * 0.001, tolerance * 4)) {
        accepted.push({ ...cylinder, low, high });
      }
    }
    cylinders.push(...accepted);
  }
  return cylinders;
}

export function classifyCylinderFaces(mesh, cylinders, displacement) {
  if (!cylinders.length) return null;
  const assignments = new Int16Array(mesh.doubleAreas.length);
  const errors = new Float32Array(assignments.length).fill(Infinity);
  let frame, projected;
  for (const [index, cylinder] of cylinders.entries()) {
    if (cylinder.frame !== frame) {
      frame = cylinder.frame;
      projected = project(mesh.positions, frame);
    }
    scanWallFaces(mesh, projected, cylinder, displacement, (face, sign, error) => {
      if (error >= errors[face]) return;
      errors[face] = error;
      assignments[face] = sign * (index + 1);
    });
  }
  return assignments;
}

export function writeCylinderNormal(cylinder, positions, source, normals, target, sign) {
  const { frame: { u, v }, x, y } = cylinder;
  const px = dotAt(positions, source, u) - x, py = dotAt(positions, source, v) - y;
  const scale = sign / Math.hypot(px, py);
  for (let axis = 0; axis < 3; axis++) {
    normals[target + axis] = (u[axis] * px + v[axis] * py) * scale;
  }
}
