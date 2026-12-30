import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { musicFileStem } from '../app/shared/music-filename.mjs';
import { createScriptQueue, restoreJobs } from '../app/shared/script-queue.mjs';
import { splitScript, parseScoreResponse, materialTexts } from '../app/shared/script-score.mjs';
import { createDesktopServer } from '../app/server/desktop-server.mjs';
import { createApiService } from '../app/shared/api-service.mjs';
import { exportScriptMaterials } from '../app/electron/material-export.mjs';
import { startMock, score, script, wav } from './script-test-fixtures.mjs';

const input = { title: '雨夜', script, lines: splitScript(script), hint: '温暖克制', durationSeconds: 90 };
const gemini = { providerId: 'g', model: 'gemini-test', baseUrl: 'http://mock/v1', protocol: 'gemini' };
const suno = { providerId: 's', model: 'suno-test', baseUrl: 'http://mock/v1', protocol: 'suno' };
function harness(overrides = {}) {
  const saved = [], calls = []; let time = 100000, num = 0;
  const q = createScriptQueue({ save: jobs => saved.push(structuredClone(jobs)), getProvider: id => ({ ...(id === 'g' ? gemini : suno), apiKey: 'mock-secret' }), now: () => time, uuid: () => String(++num), request: async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith('/score')) return { score };
    if (url.endsWith('/generate')) return { tracks: [{ id: 't1', taskId: 't1', status: 'pending' }] };
    return { tracks: [{ id: 'clip', taskId: 't1', status: 'complete', taskStatus: 'success', audioUrl: 'http://mock/music.wav' }] };
  }, exportMaterials: async () => ({ ok: true, path: 'mock-folder' }), ...overrides });
  return { q, saved, calls, advance: () => { time += 9000; } };
}
test('organizer extracts only English subtitles and preserves decimal numbers and punctuation', () => {
  const lines = splitScript(script);
  assert.equal(lines.length, 5); assert.equal(lines[0].kind, 'dialogue'); assert.equal(lines[0].text, 'Why are you still here?'); assert.equal(lines[0].speaker, ''); assert.equal(lines[0].sourceLine, 3);
  assert.equal(splitScript('\n\n[EN] LIN: Hello.')[0].sourceLine, 3);
  assert.throws(() => splitScript('a'.repeat(30001)), /30000/);
});
test('whole-script tasks do not accept a scene rewrite request', async () => {
  const { q, calls, advance } = harness();
  const id = q.add(input, gemini, suno);
  q.start();
  await q.tick();
  await q.tick();
  advance();
  await q.tick();
  q.pause();
  const completed = q.snapshot().jobs.find(job => job.id === id);
  assert.equal(completed.status, 'complete');
  const requestCount = calls.length;
  await assert.rejects(q.rewriteScenePrompt(id, '低音弦乐、克制'), /不可重写/);
  assert.equal(calls.length, requestCount);
  assert.deepEqual(q.snapshot().jobs.find(job => job.id === id), completed);
});
test('rewriting one scene sends only that scene and leaves its sibling prompt intact', async () => {
  const source = '[EN] LIN: It rained all night.\n[EN] LIN: The sun is rising.';
  const selected = { id: 'morning', title: '日出', startLine: 2, endLine: 2, summary: '天亮', keywords: ['希望'] };
  const originalScore = parseScoreResponse(JSON.stringify(score));
  const { q, calls, saved } = harness({ initial: [
    { ...input, id: 'night', batchId: 'episode', script: source, lines: splitScript(source).slice(0, 1),
      segment: { id: 'night', title: '夜雨', startLine: 1, endLine: 1 }, status: 'pending', score: originalScore, gemini, suno, tracks: [], taskIds: ['night-track'] },
    { ...input, id: 'morning', batchId: 'episode', script: source, lines: splitScript(source).slice(1),
      segment: selected, status: 'complete', score: originalScore, gemini, suno, tracks: [], taskIds: ['morning-track'] },
  ] });
  const before = q.snapshot().jobs;
  assert.equal(await q.rewriteScenePrompt('morning', '柔和钢琴\n慢慢变明亮'), true);
  assert.deepEqual(calls.map(call => call.url), ['/api/script/score']);
  assert.equal(calls[0].body.script, '[EN] LIN: The sun is rising.');
  assert.equal(calls[0].body.lines[0].sourceLine, 1);
  assert.match(calls[0].body.hint, /柔和钢琴\n慢慢变明亮/);
  assert.deepEqual(q.snapshot().jobs[0], before[0]);
  assert.deepEqual(q.snapshot().jobs[1].score, before[1].score);
  assert.deepEqual(q.snapshot().jobs[1].taskIds, before[1].taskIds);
  assert.equal(saved.at(-1)[1].promptRevision.keywords, '柔和钢琴\n慢慢变明亮');
  await assert.rejects(q.rewriteScenePrompt('episode', '钢琴'), /不可重写/);
  assert.equal(calls.length, 1);
});
test('strict Gemini schema and CSV escaping', () => {
  assert.throws(() => parseScoreResponse('Here is a song'), /JSON/);
  assert.throws(() => parseScoreResponse(JSON.stringify({ ...score, style: 'a'.repeat(1001) })), /1000/);
  assert.throws(() => parseScoreResponse(JSON.stringify({ ...score, structure: [{ tag: 'Intro', content: 'hi' }] })), /2–8/);
  assert.throws(() => parseScoreResponse(JSON.stringify({ ...score, structure: [{ tag: '[Intro]', content: 'hi' }, score.structure[1]] })), /方括号/);
  const normalized = parseScoreResponse('```json\n' + JSON.stringify(score) + '\n```'); assert.equal(normalized.instrumental, true); assert.match(normalized.prompt, /\[Instrumental\]/);
  const texts = materialTexts({ ...input, lines: [{ text: '=IMPORT("secret")', speaker: 'A', kind: 'dialogue' }], score: normalized });
  assert.match(texts['台词清单.csv'], /'=IMPORT/); assert.doesNotMatch(texts['逐行台词.txt'], /场景：/);
});
test('one score per whole script, queued FIFO, persisted before paid calls, keys not persisted', async () => {
  const { q, calls, saved } = harness(); q.add(input, gemini, suno); q.add(input, gemini, suno); q.start();
  await q.tick(); assert.equal(q.snapshot().jobs[0].status, 'ready'); await q.tick(); assert.equal(q.snapshot().jobs[0].status, 'pending');
  await q.tick(); assert.equal(q.snapshot().jobs[0].status, 'complete'); assert.equal(calls.filter(c => c.url.endsWith('/generate')).length, 1);
  assert.equal(q.snapshot().jobs[1].status, 'queued'); assert.equal(calls[0].body.lines.length, input.lines.length);
  assert.ok(saved.some(j => j[0].status === 'submitting')); assert.doesNotMatch(JSON.stringify(saved), /mock-secret/);
});
test('pause during planning prevents submission; restart ready needs an explicit start', async () => {
  let resolve; const gate = new Promise(r => { resolve = r; }); let calls = 0;
  const { q, saved } = harness({ request: async () => { calls++; await gate; return { score }; } }); q.add(input, gemini, suno); q.start();
  const pending = q.tick(); q.pause(); resolve(); await pending; await q.tick(); assert.equal(calls, 1); assert.equal(q.snapshot().jobs[0].status, 'ready');
  const restored = harness({ initial: saved.at(-1) }); await restored.q.tick(); assert.equal(restored.calls.length, 0);
});
test('interrupted or timed-out submission never resubmits; recover task ID queries only', async () => {
  const base = harness(); base.q.add(input, gemini, suno); const raw = base.q.snapshot().jobs[0];
  const { q, calls } = harness({ initial: [{ ...raw, status: 'submitting', score: parseScoreResponse(JSON.stringify(score)) }] });
  assert.equal(q.snapshot().jobs[0].status, 'uncertain'); assert.throws(q.start, /未知/); await q.tick(); assert.equal(calls.length, 0);
  q.recover(raw.id, 't1'); await q.tick(); assert.equal(calls[0].url, '/api/music/query'); assert.equal(q.snapshot().jobs[0].status, 'complete');
  const failing = harness({ request: async url => { if (url.endsWith('/score')) return { score }; throw new Error('network timeout'); } });
  failing.q.add(input, gemini, suno); failing.q.start(); await failing.q.tick(); await failing.q.tick(); assert.equal(failing.q.snapshot().jobs[0].status, 'uncertain'); await failing.q.tick();
  assert.throws(() => restoreJobs({}), /缓存/);
});
test('Apilio sends the V6 wire ID for suno_music in both modes and preserves other relays', async () => {
  const calls = [];
  const api = createApiService(async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return Response.json({ data: { task_id: 'mock-id' } });
  });
  for (const host of ['api.apilio.ai', 'mock.example']) {
    for (const customMode of [true, false]) {
      const provider = { baseUrl: `https://${host}/v1`, protocol: 'openai', apiKey: 'fake' };
      await api('/api/music/generate', { provider, model: 'suno_music', prompt: 'test', style: 'strings', customMode, instrumental: true });
      const { url, body } = calls.at(-1);
      assert.equal(url, `https://${host}/suno/submit/music`);
      assert.equal(body.model, 'suno_music');
      assert.equal(body.mv, host === 'api.apilio.ai' ? 'chirp-hawk' : undefined);
      assert.equal(body.make_instrumental, true);
      assert.match(customMode ? body.prompt : body.gpt_description_prompt, /test/);
    }
  }
  assert.equal(calls.length, 4);
});
test('explicit Suno refusal stops the queue without losing the score or duplicating a paid request', async () => {
  let calls = 0;
  const api = createApiService(async () => {
    calls++;
    return Response.json({ error: { message: '模型 suno 已禁用 (request id: req-sample) mock-secret' } }, { status: 428 });
  });
  const { q } = harness({request: async (url, body) => {
    if (url.endsWith('/score')) return { score };
    const result = await api(url, body);
    assert.equal(result.status, 502);
    assert.equal(result.body.code, 'SUNO_MODEL_DISABLED');
    throw Object.assign(new Error(result.body.error), { code: result.body.code });
  }});
  const id = q.add(input, gemini, suno);
  q.start();
  await q.tick(); await q.tick(); await q.tick();
  const job = q.snapshot().jobs[0];
  assert.equal(q.snapshot().running, false);
  assert.equal(job.status, 'error');
  assert.match(job.error, /suno-test.*428.*模型 suno 已禁用.*req-sample/);
  assert.doesNotMatch(job.error, /mock-secret|提交可能已成功/);
  assert.equal(job.score.style, score.style);
  q.retryPlan(id);
  assert.equal(q.snapshot().jobs[0].status, 'ready');
  await q.tick();
  assert.equal(calls, 1);
});
test('unrelated 428 or a returned task ID do not imply a definitive rejection', async () => {
  for (const payload of [{ message: 'precondition required' }, { message: '模型 suno 已禁用', data: { task_id: 'known' } }]) {
    const api = createApiService(async () => Response.json(payload, { status: 428 }));
    await assert.rejects(api('/api/music/generate', { provider: { ...suno, apiKey: 'fake' }, model: 'suno_music', prompt: 'test' }), err => err.upstreamStatus === 428 && !err.code);
  }
});
test('Suno connection test distinguishes a listed model from permission and respects a refused query', async () => {
  const input = { provider: { ...suno, apiKey: 'fake' }, model: 'suno_music' };
  const listed = createApiService(async () => Response.json({ data: [{ id: 'suno_music' }] }));
  assert.match((await listed('/api/providers/test', input)).body.message, /未验证生成权限/);
  const probe = createApiService(async url => {
    if (url.pathname.endsWith('/models')) return Response.json({ data: [] });
    assert.equal(url.pathname, '/suno/fetch');
    return Response.json({ message: '模型 suno 已禁用' }, { status: 400 });
  });
  await assert.rejects(probe('/api/providers/test', input), /已禁用/);
});
test('full disk before submit blocks the paid request', async () => {
  let fail = false, requests = 0;
  const { q } = harness({ save: jobs => { if (fail && jobs[0]?.status === 'submitting') throw new Error('disk full'); }, request: async () => { requests++; return { score }; } });
  q.add(input, gemini, suno); q.start(); await q.tick(); fail = true; await q.tick(); assert.equal(requests, 1); assert.equal(q.snapshot().running, false);
});
test('query failures pause without resubmission; continue query preserves task', async () => {
  const base = harness(); base.q.add(input, gemini, suno); const raw = base.q.snapshot().jobs[0]; let requests = 0;
  const { q, advance } = harness({ initial: [{ ...raw, status: 'pending', taskIds: ['t1'], monitoringSince: 100000 }], request: async url => { requests++; assert.equal(url, '/api/music/query'); throw new Error('offline'); } });
  for (let i = 0; i < 3; i++) { await q.tick(); advance(); } assert.equal(q.snapshot().jobs[0].status, 'pausedQuery'); await q.tick(); assert.equal(requests, 3);
  q.recover(raw.id); await q.tick(); assert.equal(requests, 4);
});
test('known task IDs remain visible when persistence fails after a successful submission', async () => {
  let fail = false;
  const { q } = harness({ save: jobs => { if (fail && jobs[0]?.monitoringSince) throw new Error('disk full'); } });
  q.add(input, gemini, suno); q.start(); await q.tick(); fail = true; await q.tick();
  assert.equal(q.snapshot().jobs[0].status, 'uncertain'); assert.deepEqual(q.snapshot().jobs[0].taskIds, ['t1']);
});
test('failed exports retry only download, preserve complete track', async () => {
  let attempts = 0; const { q, calls } = harness({ exportMaterials: async () => { if (++attempts === 1) throw new Error('offline'); return { ok: true, path: 'saved' }; } });
  const id = q.add(input, gemini, suno, 'output'); q.start(); await q.tick(); await q.tick(); await q.tick(); await q.tick();
  assert.equal(q.snapshot().jobs[0].status, 'complete'); assert.equal(q.snapshot().jobs[0].exportState, 'error'); await q.export(id, 'output'); assert.equal(q.snapshot().jobs[0].exportState, 'done'); assert.equal(calls.filter(c => c.url.endsWith('/generate')).length, 1);
});
test('native Gemini and OpenAI-compatible Gemini → Suno → audio saved directly in selected directory', async () => {
  const mock = await startMock(); const app = await createDesktopServer({ clientDirectory: path.resolve('app/dist/client'), port: 0 });
  const appUrl = `http://127.0.0.1:${app.address().port}`;
  const directory = await mkdtemp(path.resolve('.generated/tests/test-flat-music-'));
  const post = async (route, body) => { const r = await fetch(appUrl + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data; };
  try {
    for (const protocol of ['gemini', 'openai']) {
      const provider = { protocol, baseUrl: mock.url + (protocol === 'gemini' ? '/v1beta' : '/v1'), apiKey: 'local-test-key' };
      const planned = await post('/api/script/score', { ...input, provider, model: 'gemini-test' });
      const musicProvider = { ...provider, protocol: 'suno', baseUrl: mock.url + '/v1' };
      const submitted = await post('/api/music/generate', { ...planned.score, provider: musicProvider, model: 'suno-test' });
      const queried = await post('/api/music/query', { provider: musicProvider, model: 'suno-test', ids: submitted.tracks.map(t => t.taskId) });
      assert.ok(queried.tracks[0].audioUrl); assert.match(queried.tracks[0].status, /complete|success/i);
      const result = await exportScriptMaterials({ directory, job: { ...input, score: planned.score, primary: queried.tracks[0], taskIds: submitted.tracks.map(t => t.taskId) } });
      assert.equal(result.ok, true); assert.equal(result.kind, 'audio'); assert.equal(path.dirname(result.path), directory);
      assert.equal(path.basename(result.path), musicFileStem(planned.score) + (protocol === 'gemini' ? '' : '_2') + '.wav');
      assert.deepEqual(await readFile(result.path), wav());
    }
    const files = await readdir(directory); assert.equal(files.length, 2); assert.ok(files.every(name => name.endsWith('.wav')));
    const submits = mock.calls.filter(c => c.url === '/suno/submit/music'); assert.equal(submits.length, 2);
    for (const call of submits) { assert.equal(call.body.make_instrumental, true); assert.equal(call.body.custom_mode, true); assert.doesNotMatch(call.body.prompt, /你怎么/); assert.match(call.body.prompt, /\[Intro\]/); assert.equal(call.body.tags, score.style); }
    const native = mock.calls.find(c => c.url.includes(':generateContent')); assert.ok(native.body.systemInstruction); assert.equal(native.headers['x-goog-api-key'], 'local-test-key');
    const compatible = mock.calls.find(c => c.url.endsWith('/chat/completions')); assert.equal(compatible.headers.authorization, 'Bearer local-test-key'); assert.equal(compatible.body.messages[0].role, 'system');
  } finally { await new Promise(resolve => app.close(resolve)); await mock.close(); }
});
test('export rejects relative paths, text responses, and streamed size overflow without partial material folders', async () => {
  const directory = path.resolve('.generated/tests/test-export-failures'); await mkdir(directory, { recursive: true });
  const job = { ...input, title: '../CON', score, primary: { audioUrl: 'http://mock/audio' }, taskIds: [] };
  await assert.rejects(exportScriptMaterials({ directory: '../relative', job }), /绝对/);
  await assert.rejects(exportScriptMaterials({ directory, job }, { fetcher: async () => new Response('<html>error</html>', { headers: { 'content-type': 'text/html' } }) }), /文本/);
  await assert.rejects(exportScriptMaterials({ directory, job }, { fetcher: async () => new Response(wav()), maxBytes: 30 }), /250 MB/);
  await assert.rejects(exportScriptMaterials({ directory, job }, { fetcher: async () => new Response(Buffer.from('not audio but binary content')) }), /不是/);
  assert.deepEqual(await readdir(directory), []);
});
