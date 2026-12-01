import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const run = (exe, args) => {
  const result = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 45000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  return result.stdout.trim();
};
const toolsReady = ['ffmpeg.exe', 'ffprobe.exe'].every(tool => spawnSync(tool, ['-version'], { windowsHide: true }).status === 0);

test('video repair checks, converts, preserves audio and skips existing output', { skip: process.platform !== 'win32' || !toolsReady }, async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'xm-repair-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const samples = path.join(folder, '视频 输入');
  await fs.mkdir(samples);
  const worker = path.join(folder, 'test.exe');
  const compiler = path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  run(compiler, ['/nologo', '/utf8output', '/codepage:65001', '/r:System.Web.Extensions.dll', '/out:' + worker,
    ...['app/native-host/Infrastructure.cs', 'app/native-host/VideoRepair.cs', 'tests/NativeVideoRepairTests.cs'].map(file => path.resolve(file))]);
  for (const [name, size] of [['01', '1080x1922'], ['02', '1080x1918'], ['03', '1080x1920'], ['04', '320x240']]) {
    run('ffmpeg.exe', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=' + size + ':r=5',
      '-f', 'lavfi', '-i', 'sine=frequency=500', '-t', '0.2', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(samples, name + '.mp4')]);
  }
  const inspect = mode => run(worker, [samples, mode]).split(/\r?\n/).map(line => JSON.parse(line));
  const previews = inspect('preview');
  assert.deepEqual(previews.map(row => row.status), ['preview', 'preview', 'skip', 'preview']);
  assert.match(previews[0].detail, /居中裁切/);
  assert.equal((await fs.readdir(samples)).length, 4);
  const result = inspect('run');
  assert.deepEqual(result.map(row => row.status), ['done', 'done', 'skip', 'done']);
  for (const row of result.filter(row => row.output)) {
    const actual = JSON.parse(run('ffprobe.exe', ['-v', 'error', '-show_streams', '-of', 'json', row.output])).streams;
    assert.deepEqual([actual[0].width, actual[0].height, actual[0].sample_aspect_ratio], [1080, 1920, '1:1']);
    const audio = file => run('ffmpeg.exe', ['-v', 'error', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'hash', '-']);
    assert.equal(audio(row.output), audio(row.file));
  }
  assert.deepEqual(inspect('run').map(row => row.status), ['skip', 'skip', 'skip', 'skip']);
});
