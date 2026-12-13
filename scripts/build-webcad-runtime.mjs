import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

const options = process.argv.slice(2);
const forceWorktree = options.includes('--worktree');
const release = options.includes('--release');
const [webcad, scratch, output, ref] = options.filter(option => option !== '--worktree' && option !== '--release');
if (!webcad || !scratch || (forceWorktree && ref) || (release && (forceWorktree || ref))) {
  throw new Error('Usage: node scripts/build-webcad-runtime.mjs <WebCAD checkout> <empty build directory> [output directory] [WebCAD ref | --worktree | --release]');
}
const sourceRef = release ? '374d5925ce5ab53e684c321ded2fea35766b5cc3' : ref;
const root = resolve(import.meta.dirname, '..');
const out = output ? resolve(output) : join(root, 'cad-viewer', 'webcad-runtime');
const standalone = output ? join(scratch, 'standalone') : join(root, 'cad-viewer');
await mkdir(scratch, { recursive: true });
await mkdir(out, { recursive: true });
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { ...options, stdio: 'inherit' });
  if (result.status !== 0) throw result.error ?? new Error(`${command} exited with ${result.status}`);
}

function git(args) {
  const result = spawnSync('git', ['-C', webcad, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw result.error ?? new Error(result.stderr.trim());
  return result.stdout;
}
const sourcePaths = ['src', 'contracts', 'LICENSES', 'CORRESPONDING_SOURCE.md'];
const revision = git(['rev-parse', `${sourceRef ?? 'HEAD'}^{commit}`]).trim();
const worktree = forceWorktree || (!sourceRef && Boolean(git(['status', '--porcelain', '--', ...sourcePaths]).trim()));
if (worktree) {
  const paths = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sourcePaths]);
  for (const file of new Set(paths.split('\0').filter(Boolean))) {
    const target = join(scratch, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(webcad, file), target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
} else {
  const archive = join(scratch, 'webcad-source.tar');
  run('git', ['-C', webcad, 'archive', '--format=tar', `--output=${archive}`, revision, ...sourcePaths]);
  run('tar', ['-xf', archive, '-C', scratch]);
}
const integration = join(scratch, 'cadviewer');
await mkdir(integration, { recursive: true });
for (const file of ['viewport.js', 'worker.js', 'gzip-wasm.mjs']) {
  await copyFile(join(import.meta.dirname, 'webcad-runtime', file), join(integration, file));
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
const bundle = await require('esbuild').build({
  entryPoints: [join(integration, 'viewport.js'), join(integration, 'worker.js')],
  outdir: out, bundle: true, format: 'esm', target: 'es2022', minify: true,
  write: false,
  external: ['./replicad_single.js'],
  nodePaths: [join(resolve(webcad), 'node_modules')],
  define: {
    'import.meta.env': JSON.stringify({ BASE_URL: './' }),
    __CADVIEWER_GZIP_WASM__: JSON.stringify(compressedName),
  },
});
const entries = {};
for (const output of bundle.outputFiles) {
  const name = basename(output.path, '.js');
  const hash = createHash('sha256').update(output.contents).digest('hex').slice(0, 16);
  const file = `${name}-${hash}.js`;
  await writeFile(join(out, file), output.contents);
  entries[name] = file;
}
for (const license of ['three-0.180.0-MIT.txt', 'replicad-1.1.0-MIT.txt', 'replicad-opencascadejs-1.1.0-LGPL-2.1-only.txt', 'OCCT-modeling-8.0.1-exception.txt']) {
  await copyFile(join(scratch, 'LICENSES', license), join(out, license));
}
await copyFile(join(scratch, 'CORRESPONDING_SOURCE.md'), join(out, 'WEBCAD-SOURCE.md'));

// Source-only CADViewer can use the same STL shading snapshot offline.
const cylinder = await readFile(join(scratch, 'src/mesh/stl-cylinder-normals.js'), 'utf8');
const cylinderHash = createHash('sha256').update(cylinder).digest('hex').slice(0, 16);
const display = await readFile(join(scratch, 'src/mesh/stl-display-normals.js'), 'utf8');
const snapshotHeader = file => `// Standalone snapshot generated from WebCAD src/mesh/${file} by scripts/build-webcad-runtime.mjs.\n`;
await mkdir(standalone, { recursive: true });
await writeFile(join(standalone, 'stl-cylinder-normals.js'), snapshotHeader('stl-cylinder-normals.js') + cylinder);
await writeFile(join(standalone, 'stl-display-normals.js'), snapshotHeader('stl-display-normals.js') +
  display.replace("'./stl-cylinder-normals.js'", `'./stl-cylinder-normals.js?v=${cylinderHash}'`));

await writeFile(join(out, 'preview-runtime.json'), JSON.stringify({
  version: 1, webcadRevision: revision, sourceMode: worktree ? 'worktree' : 'commit',
  viewport: entries.viewport, worker: entries.worker,
}, null, 2) + '\n');
