import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildSurface } from '../core/sample.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function python() {
  if (process.env.MESH_STUDIO_PYTHON) return [process.env.MESH_STUDIO_PYTHON];
  const windows = process.platform === 'win32';
  const local = root + (windows ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  if (existsSync(local)) return [local];

  // Use an existing interpreter only. Keep uv's inspection cache in this project.
  const found = spawnSync('uv', ['python', 'find', '--offline', '--no-python-downloads', '3.12'], {
    encoding: 'utf8', windowsHide: true, cwd: root,
    env: { ...process.env, UV_CACHE_DIR: root + '.local/uv-cache' }
  });
  if (found.status === 0) return [found.stdout.trim()];
  return windows ? ['py', '-3'] : ['python3'];
}

export function runPython(script, input) {
  const [exe, ...args] = python();
  const result = spawnSync(exe, [...args, '-I', '-B', script], {
    cwd: root, input, windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 2 ** 20
  });
  if (result.status !== 0) {
    throw new Error('Python を起動できません。MESH_STUDIO_PYTHON に Python 3 の実行ファイルを指定してください。\n'
      + (result.stderr || result.error?.message || ''));
  }
  return JSON.parse(result.stdout);
}

export function makeScene() {
  const mesh = buildSurface();
  const ref = {
    sceneId: 'surface-sample',
    baseId: createHash('sha256').update(JSON.stringify(mesh)).digest('hex'),
    revision: 0
  };
  const summary = {
    ...ref, units: 'mm', up: 'Y', handedness: 'right',
    vertexCount: mesh.positionsMm.length, triangleCount: mesh.triangles.length
  };
  return { ref, summary, mesh: { ...ref, ...mesh } };
}
