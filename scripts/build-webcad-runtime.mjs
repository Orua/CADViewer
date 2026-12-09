import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [webcad, scratch, output] = process.argv.slice(2);
if (!webcad || !scratch) throw new Error('Usage: node scripts/build-webcad-runtime.mjs <WebCAD checkout> <empty build directory> [output directory]');
const ref = '6308ccdb2c6c6999cdd1db53030330a5313843c2';
const root = resolve(import.meta.dirname, '..');
const out = output ? resolve(output) : join(root, 'cad-viewer', 'webcad-runtime');
await mkdir(scratch, { recursive: true });
await mkdir(out, { recursive: true });
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { ...options, stdio: 'inherit' });
  if (result.status !== 0) throw result.error ?? new Error(`${command} exited with ${result.status}`);
}
const archive = join(scratch, 'webcad-source.tar');
run('git', ['-C', webcad, 'archive', '--format=tar', `--output=${archive}`, ref, 'src', 'contracts', 'LICENSES', 'CORRESPONDING_SOURCE.md']);
run('tar', ['-xf', archive, '-C', scratch]);
const integration = join(scratch, 'cadviewer');
await mkdir(integration, { recursive: true });
for (const file of ['viewport.js', 'worker.js', 'gzip-wasm.mjs']) {
  await copyFile(join(import.meta.dirname, 'webcad-runtime', file), join(integration, file));
}
for (const file of ['stl-display-normals.js', 'stl-cylinder-normals.js']) {
  await copyFile(join(root, 'cad-viewer', file), join(integration, file));
}
const materials = join(scratch, 'src', 'metal-materials.js');
const materialSource = await readFile(materials, 'utf8');
await writeFile(materials, materialSource.replaceAll('${base}render-assets/', '${base}'));
const vendor = join(webcad, 'vendor', 'replicad-opencascadejs', 'dist');
const files = {
  'replicad_single.js': '8fb9b595d7ab0c29fd7d4ab3fb6cd1305e4de752ccef58c4f387754da496ad97',
  'replicad_single.wasm': 'f5384e3032591f3af04ce5c73b821b831beefebfd30b052052bc9259f089f7b3',
};
for (const [file, hash] of Object.entries(files)) {
  const path = join(vendor, file);
  if (createHash('sha256').update(await readFile(path)).digest('hex') !== hash) throw new Error(`Unexpected OCCT runtime: ${file}`);
  await copyFile(path, join(out, file));
}
const wasm = await readFile(join(out, 'replicad_single.wasm'));
const compressedWasm = gzipSync(wasm, { level: 6 });
const compressedHash = createHash('sha256').update(compressedWasm).digest('hex').slice(0, 16);
const compressedName = 'replicad-single-' + compressedHash + '.wasm-gzip.bin';
await writeFile(join(out, compressedName), compressedWasm);
const require = createRequire(join(resolve(webcad), 'package.json'));
await require('esbuild').build({
  entryPoints: [join(integration, 'viewport.js'), join(integration, 'worker.js')],
  outdir: out, bundle: true, format: 'esm', target: 'es2022', minify: true,
  external: ['./replicad_single.js'],
  nodePaths: [join(resolve(webcad), 'node_modules')],
  define: {
    'import.meta.env': JSON.stringify({ BASE_URL: './' }),
    __CADVIEWER_GZIP_WASM__: JSON.stringify(compressedName),
  },
});
for (const license of ['three-0.180.0-MIT.txt', 'replicad-1.1.0-MIT.txt', 'replicad-opencascadejs-1.1.0-LGPL-2.1-only.txt', 'OCCT-modeling-8.0.1-exception.txt']) {
  await copyFile(join(scratch, 'LICENSES', license), join(out, license));
}
await copyFile(join(scratch, 'CORRESPONDING_SOURCE.md'), join(out, 'WEBCAD-SOURCE.md'));
