import { repairExtrusionNormals } from './extrusion-normals.js?v=20260910-3';
import { buildSurfaceBoundaryCoordinates } from './surface-boundaries.js?v=20261010-1';

const DEFAULT_MODEL_COLOR = [0.36, 0.65, 0.93];

function fail(message) {
  throw new Error(message);
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function normalizeVector(x, y, z) {
  const length = Math.hypot(x, y, z);
  return length < 1e-12 ? [0, 0, 1] : [x / length, y / length, z / length];
}

function faceNormal(a, b, c) {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  return normalizeVector(
    uy * vz - uz * vy,
    uz * vx - ux * vz,
    ux * vy - uy * vx,
  );
}

function normalizeColor(value, fallback = DEFAULT_MODEL_COLOR) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return fallback;
  const color = [Number(value[0]), Number(value[1]), Number(value[2])];
  if (color.some((component) => !Number.isFinite(component))) return fallback;
  const divisor = Math.max(...color) > 1 ? 255 : 1;
  return color.map((component) => clamp(component / divisor, 0, 1));
}

function colorKeyAt(colors, index) {
  const red = Math.round(clamp(colors[index], 0, 1) * 255);
  const green = Math.round(clamp(colors[index + 1], 0, 1) * 255);
  const blue = Math.round(clamp(colors[index + 2], 0, 1) * 255);
  return red * 65536 + green * 256 + blue;
}

function dominantMaterialMask(colors, useInputColors) {
  const metalness = new Float32Array(colors.length / 3);
  if (!useInputColors) {
    metalness.fill(1);
    return metalness;
  }

  // A monochrome model is metal regardless of its colour. No named-colour
  // exclusions: multicolour models use only the agreed colour families.
  const firstColor = colorKeyAt(colors, 0);
  let monochrome = true;
  for (let index = 3; index < colors.length; index += 3) {
    if (colorKeyAt(colors, index) !== firstColor) { monochrome = false; break; }
  }
  if (monochrome) { metalness.fill(1); return metalness; }

  let previous = -3;
  let value = 0;
  for (let index = 0; index < colors.length; index += 3) {
    if (colors[index] !== colors[previous] || colors[index + 1] !== colors[previous + 1] || colors[index + 2] !== colors[previous + 2]) {
      value = isMetalCandidate(colors.subarray(index, index + 3)) ? 1 : 0;
      previous = index;
    }
    metalness[index / 3] = value;
  }
  return metalness;
}

// OCCT returns linear RGB. Classify in display RGB so the tolerance agrees
// with Creo colour swatches. This is a user convention, not material inference.
export function isMetalCandidate(linearColor) {
  const rgb = Array.from(linearColor, value => {
    const v = clamp(value, 0, 1);
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  });
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const delta = max - min;
  const saturation = max > 0 ? delta / max : 0;
  let hue = 0;
  if (delta > 0.00001) {
    hue = 60 * (max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4);
    if (hue < 0) hue += 360;
  }
  // Broad family ranges, not a red/white/blue exception list.
  const gold = hue >= 28 && hue <= 65 && saturation >= 0.22 && max >= 0.25;
  const grey = saturation <= 0.12 && max >= 0.20 && max <= 0.94;
  const blueGrey = hue >= 185 && hue <= 245 && saturation <= 0.32 && max >= 0.25 && max <= 0.98;
  const lightBlue = hue >= 185 && hue <= 245 && saturation <= 0.55 && min >= 0.40 && max <= 0.98;
  return gold || grey || blueGrey || lightBlue;
}

function finalizeGeometry(rawPositions, rawNormals, rawColors, format, surfaceBoundaries = null) {
  if (!rawPositions.length || rawPositions.length % 9 !== 0) {
    fail('文件中没有可显示的三角面。');
  }
  if (rawNormals.length !== rawPositions.length) {
    fail('模型法线数据不完整。');
  }

  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < rawPositions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = Number(rawPositions[index + axis]);
      if (!Number.isFinite(value)) fail('模型包含无效坐标。');
      minimum[axis] = Math.min(minimum[axis], value);
      maximum[axis] = Math.max(maximum[axis], value);
    }
  }

  const center = [
    (minimum[0] + maximum[0]) / 2,
    (minimum[1] + maximum[1]) / 2,
    (minimum[2] + maximum[2]) / 2,
  ];
  const dimensions = {
    x: maximum[0] - minimum[0],
    y: maximum[1] - minimum[1],
    z: maximum[2] - minimum[2],
  };
  const positions = rawPositions instanceof Float32Array ? rawPositions : new Float32Array(rawPositions.length);
  const normals = rawNormals instanceof Float32Array ? rawNormals : new Float32Array(rawNormals);
  const useInputColors = rawColors && rawColors.length === rawPositions.length;
  const colors = useInputColors ? rawColors : new Float32Array(rawPositions.length);

  for (let index = 0; index < rawPositions.length; index += 3) {
    positions[index] = rawPositions[index] - center[0];
    positions[index + 1] = rawPositions[index + 1] - center[1];
    positions[index + 2] = rawPositions[index + 2] - center[2];
    if (!useInputColors) colors.set(DEFAULT_MODEL_COLOR, index);
  }
  const metalness = dominantMaterialMask(colors, useInputColors);

  return {
    positions,
    normals,
    colors,
    metalness,
    surfaceBoundaries: surfaceBoundaries || new Float32Array(rawPositions.length).fill(1),
    triangles: positions.length / 9,
    dimensions,
    radius: Math.max(Math.hypot(dimensions.x, dimensions.y, dimensions.z) / 2, 0.001),
    format,
  };
}

function parseBinaryStl(buffer, faceCount) {
  const view = new DataView(buffer);
  const positions = new Float32Array(faceCount * 9);
  const normals = new Float32Array(faceCount * 9);
  let sourceOffset = 84;
  let targetOffset = 0;

  for (let face = 0; face < faceCount; face += 1) {
    let normal = [
      view.getFloat32(sourceOffset, true),
      view.getFloat32(sourceOffset + 4, true),
      view.getFloat32(sourceOffset + 8, true),
    ];
    sourceOffset += 12;
    const vertices = [];
    for (let vertex = 0; vertex < 3; vertex += 1) {
      vertices.push([
        view.getFloat32(sourceOffset, true),
        view.getFloat32(sourceOffset + 4, true),
        view.getFloat32(sourceOffset + 8, true),
      ]);
      sourceOffset += 12;
    }
    sourceOffset += 2;
    normal = Math.hypot(...normal) < 1e-12
      ? faceNormal(vertices[0], vertices[1], vertices[2])
      : normalizeVector(...normal);
    for (const vertex of vertices) {
      positions.set(vertex, targetOffset);
      normals.set(normal, targetOffset);
      targetOffset += 3;
    }
  }
  return finalizeGeometry(positions, normals, null, 'Binary STL');
}

function parseAsciiStl(buffer) {
  const text = new TextDecoder('utf-8').decode(buffer);
  const positions = [];
  const normals = [];
  let vertices = [];
  let normal;

  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'facet' && parts[1] === 'normal') {
      normal = [Number.parseFloat(parts[2]), Number.parseFloat(parts[3]), Number.parseFloat(parts[4])];
    } else if (parts[0] === 'vertex' && parts.length >= 4) {
      vertices.push([Number.parseFloat(parts[1]), Number.parseFloat(parts[2]), Number.parseFloat(parts[3])]);
      if (vertices.length === 3) {
        const validNormal = normal && normal.every(Number.isFinite);
        const triangleNormal = validNormal ? normalizeVector(...normal) : faceNormal(...vertices);
        for (const vertex of vertices) {
          positions.push(...vertex);
          normals.push(...triangleNormal);
        }
        vertices = [];
      }
    }
  }
  return finalizeGeometry(positions, normals, null, 'ASCII STL');
}

export function parseStl(buffer) {
  if (!(buffer instanceof ArrayBuffer)) fail('STL 数据必须是 ArrayBuffer。');
  if (buffer.byteLength < 15) fail('文件过小，不是有效的 STL。');

  let isBinary = false;
  let faceCount = 0;
  if (buffer.byteLength >= 84) {
    const view = new DataView(buffer);
    faceCount = view.getUint32(80, true);
    const expectedSize = 84 + faceCount * 50;
    const header = new TextDecoder('ascii')
      .decode(buffer.slice(0, Math.min(80, buffer.byteLength)))
      .trim()
      .toLowerCase();
    isBinary = faceCount > 0 && expectedSize <= buffer.byteLength &&
      (expectedSize === buffer.byteLength || !header.startsWith('solid'));
  }
  return isBinary ? parseBinaryStl(buffer, faceCount) : parseAsciiStl(buffer);
}

function rebuildOcctSmoothNormals(positions, indices, sourceNormals) {
  if (!sourceNormals || sourceNormals.length !== positions.length || !indices || indices.length < 3) {
    return sourceNormals;
  }

  const accumulated = new Float64Array(positions.length);
  // Only blend triangles that already belong to the same smooth CAD region.
  // A 34-degree crease guard keeps machined edges and part boundaries crisp.
  const creaseCosine = Math.cos(34 * Math.PI / 180);

  for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
    const vertexIndices = [Number(indices[triangle]), Number(indices[triangle + 1]), Number(indices[triangle + 2])];
    const points = vertexIndices.map((vertexIndex) => {
      const offset = vertexIndex * 3;
      return [Number(positions[offset]), Number(positions[offset + 1]), Number(positions[offset + 2])];
    });
    let triangleNormal = faceNormal(points[0], points[1], points[2]);
    const sourceDirection = vertexIndices.reduce((sum, vertexIndex) => {
      const offset = vertexIndex * 3;
      sum[0] += Number(sourceNormals[offset]);
      sum[1] += Number(sourceNormals[offset + 1]);
      sum[2] += Number(sourceNormals[offset + 2]);
      return sum;
    }, [0, 0, 0]);
    if (triangleNormal[0] * sourceDirection[0] + triangleNormal[1] * sourceDirection[1] + triangleNormal[2] * sourceDirection[2] < 0) {
      triangleNormal = triangleNormal.map((component) => -component);
    }

    for (let corner = 0; corner < 3; corner += 1) {
      const vertexIndex = vertexIndices[corner];
      const offset = vertexIndex * 3;
      const sourceNormal = normalizeVector(
        Number(sourceNormals[offset]),
        Number(sourceNormals[offset + 1]),
        Number(sourceNormals[offset + 2]),
      );
      const agreement = triangleNormal[0] * sourceNormal[0] + triangleNormal[1] * sourceNormal[1] + triangleNormal[2] * sourceNormal[2];
      if (agreement < creaseCosine) continue;

      const point = points[corner];
      const previous = points[(corner + 2) % 3];
      const next = points[(corner + 1) % 3];
      const toPrevious = normalizeVector(previous[0] - point[0], previous[1] - point[1], previous[2] - point[2]);
      const toNext = normalizeVector(next[0] - point[0], next[1] - point[1], next[2] - point[2]);
      const cornerAngle = Math.acos(clamp(
        toPrevious[0] * toNext[0] + toPrevious[1] * toNext[1] + toPrevious[2] * toNext[2],
        -1,
        1,
      ));
      accumulated[offset] += triangleNormal[0] * cornerAngle;
      accumulated[offset + 1] += triangleNormal[1] * cornerAngle;
      accumulated[offset + 2] += triangleNormal[2] * cornerAngle;
    }
  }

  const smoothed = new Float32Array(sourceNormals.length);
  for (let offset = 0; offset < sourceNormals.length; offset += 3) {
    const hasContribution = Math.hypot(accumulated[offset], accumulated[offset + 1], accumulated[offset + 2]) > 1e-10;
    const normal = hasContribution
      ? normalizeVector(accumulated[offset], accumulated[offset + 1], accumulated[offset + 2])
      : normalizeVector(sourceNormals[offset], sourceNormals[offset + 1], sourceNormals[offset + 2]);
    smoothed.set(normal, offset);
  }
  return smoothed;
}

export function geometryFromOcctResult(result, format) {
  if (!result || result.success !== true || !Array.isArray(result.meshes)) {
    fail(result && result.error ? String(result.error) : 'OpenCascade 无法解析此模型。');
  }

  let triangleCount = 0;
  for (const mesh of result.meshes) {
    const indices = mesh && mesh.index && mesh.index.array;
    if (indices) triangleCount += Math.floor(indices.length / 3);
  }
  if (!triangleCount) fail('文件中没有可显示的实体网格。');

  const positions = new Float32Array(triangleCount * 9);
  const normals = new Float32Array(triangleCount * 9);
  const colors = new Float32Array(triangleCount * 9);
  const surfaceBoundaries = new Float32Array(triangleCount * 9).fill(1);
  let outputOffset = 0;

  for (const mesh of result.meshes) {
    const sourcePositions = mesh && mesh.attributes && mesh.attributes.position && mesh.attributes.position.array;
    const sourceNormals = mesh && mesh.attributes && mesh.attributes.normal && mesh.attributes.normal.array;
    const indices = mesh && mesh.index && mesh.index.array;
    if (!sourcePositions || !indices) continue;
    surfaceBoundaries.set(buildSurfaceBoundaryCoordinates(mesh), outputOffset);
    // OCCT supplies surface normals. Re-averaging the tessellation introduces
    // triangulation-dependent ripples in mirror reflections on smooth CAD faces.
    const displayNormals = sourceNormals && sourceNormals.length === sourcePositions.length
      ? repairExtrusionNormals(mesh) : rebuildOcctSmoothNormals(sourcePositions, indices, sourceNormals);

    // Missing imported appearance is not an actual cyan finish. Give unassigned
    // CAD surfaces a neutral metal candidate; explicit face colours still win.
    const defaultColor = normalizeColor(mesh.color, [0.40, 0.44, 0.50]);
    const faces = Array.isArray(mesh.brep_faces) ? mesh.brep_faces : [];
    let faceCursor = 0;
    let previousFace;
    let color = defaultColor;
    for (let triangle = 0; triangle < Math.floor(indices.length / 3); triangle += 1) {
      while (faceCursor < faces.length && triangle > faces[faceCursor].last) faceCursor += 1;
      const face = faceCursor < faces.length &&
        triangle >= faces[faceCursor].first &&
        triangle <= faces[faceCursor].last
        ? faces[faceCursor]
        : null;
      if (face !== previousFace) {
        color = normalizeColor(face?.color, defaultColor);
        previousFace = face;
      }
      for (let corner = 0; corner < 3; corner += 1) {
        const vertexIndex = Number(indices[triangle * 3 + corner]);
        const sourceOffset = vertexIndex * 3;
        const targetOffset = outputOffset + corner * 3;
        positions[targetOffset] = sourcePositions[sourceOffset];
        positions[targetOffset + 1] = sourcePositions[sourceOffset + 1];
        positions[targetOffset + 2] = sourcePositions[sourceOffset + 2];
        colors.set(color, targetOffset);
        if (displayNormals && displayNormals.length >= sourceOffset + 3) {
          normals[targetOffset] = displayNormals[sourceOffset];
          normals[targetOffset + 1] = displayNormals[sourceOffset + 1];
          normals[targetOffset + 2] = displayNormals[sourceOffset + 2];
        }
      }
      if (!displayNormals) {
        const vertices = [0, 1, 2].map((corner) => {
          const offset = Number(indices[triangle * 3 + corner]) * 3;
          return [sourcePositions[offset], sourcePositions[offset + 1], sourcePositions[offset + 2]];
        });
        const normal = faceNormal(...vertices);
        normals.set(normal, outputOffset);
        normals.set(normal, outputOffset + 3);
        normals.set(normal, outputOffset + 6);
      }
      outputOffset += 9;
    }
  }

  return finalizeGeometry(
    positions.subarray(0, outputOffset),
    normals.subarray(0, outputOffset),
    colors.subarray(0, outputOffset),
    format,
    surfaceBoundaries.subarray(0, outputOffset),
  );
}
