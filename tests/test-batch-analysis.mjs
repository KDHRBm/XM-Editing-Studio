import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { splitEpisodes, episodeHeading, batchSubtitleLines, nextBatchGroup, createBatchAnalysisQueue } from '../app/shared/batch-analysis.mjs';
import { analyzeBatchMusic } from '../app/shared/batch-music.mjs';
import { webTaskResult, analyzeWithWeb } from '../app/shared/web-script-analysis.mjs';
import { createPunctuationClipboard, restoreProtectedPunctuation } from '../app/electron/period-clipboard.mjs';
import { handleApi } from '../app/server/api-plugin.mjs';
import { splitScript } from '../app/shared/script-score.mjs';

const settings = { analyzerKey: 'webai:deepseek::DeepSeek', subtitleLanguage: 'auto' };
const script = '剧名：重逢\n# 第一集 重逢\n[EN] JACK: Hello, Mia. Wait...\n\n## EP02: The truth\n[ES] MIA: ¿Dónde estás?\n\n第３集：尾声\n小马：终于找到你了，好久不见！';
const episodes = () => splitEpisodes(script).episodes;
function fixture(options = {}) {
  let data = null, id = 0, calls = [];
  const result = group => group.map(task => ({ id: task.id, analyzer: 'DeepSeek', revision: 'r1', value: { analysis: { summary: task.title, keywords: ['钢琴'] }, matches: [] } }));
  const queue = createBatchAnalysisQueue({ load: async () => data, save: async value => { data = structuredClone(value); }, makeId: () => `task-${++id}`, analyze: async group => { calls.push(group); return result(group); }, ...options });
  return { queue, calls, result, get data() { return data; } };
}
test('episode headings handle Chinese numerals, fullwidth, Markdown and EP without treating dialogue or scenes as headings', () => {
  assert.deepEqual(episodes().map(item => item.episodeNumber), [1, 2, 3]);
  assert.match(episodes()[1].script, /^剧名：重逢/);
  assert.doesNotMatch(episodes()[0].script, /The truth/);
  assert.equal(episodeHeading('第一百零二集')['number'], 102);
  assert.equal(episodeHeading('EPISODE 001 — Home')['number'], 1);
  for (const line of ['JACK: 第2集现在开始', '[EN] A: Episode 2.', '△ 第一集回忆', '1-1 修车行', '第2集台词里提到的人']) assert.equal(episodeHeading(line), null);
  assert.throws(() => splitEpisodes('第1集\nHello\n第一集\nAgain'), /重复/);
  assert.throws(() => splitEpisodes('第1集\n第2集\n台词'), /没有剧本正文/);
  assert.throws(() => splitEpisodes('第1集\n' + 'x'.repeat(30001)), /超过/);
  assert.throws(() => splitEpisodes('没有标题的剧本'), /未找到/);
});
test('batch subtitles omit punctuation for Chinese, including auto mode, while preserving Latin punctuation', () => {
  const task = { ...episodes()[2], settings };
  assert.equal(batchSubtitleLines(task).map(row => row.text).join(''), '终于找到你了好久不见');
  assert.equal(batchSubtitleLines({ ...task, settings: { ...settings, subtitleLanguage: 'zh' } }).map(row => row.text).join(''), '终于找到你了好久不见');
  assert.equal(splitScript('小马：终于找到你了，好久不见！', 'zh').map(row => row.text).join(''), '终于找到你了好久不见');
  assert.equal(batchSubtitleLines({ ...episodes()[0], settings }).map(row => row.text).join(' '), 'Hello, Mia. Wait...');
  assert.match(batchSubtitleLines({ ...episodes()[1], settings })[0].text, /¿Dónde estás\?/);
});
test('one batch call handles all imported episodes and persists separate result cards without API credentials', async () => {
  const f = fixture(); await f.queue.initialize();
  assert.equal(await f.queue.import(episodes(), { ...settings, apiKey: 'must-not-save' }), 3);
  await f.queue.start();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].length, 3);
  assert.deepEqual(f.queue.snapshot().tasks.map(task => task.status), ['complete', 'complete', 'complete']);
  assert.deepEqual(f.queue.snapshot().tasks.map(task => task.result.analysis.summary), episodes().map(episode => episode.title));
  assert.ok(f.data.tasks.every(task => task.subtitleCount > 0));
  assert.doesNotMatch(JSON.stringify(f.data), /must-not-save|apiKey/);
  assert.equal(await f.queue.import(episodes(), settings), 0, 'same paste must not spend quota twice');
  await f.queue.remove(f.data.tasks[0].id); assert.equal(f.data.tasks.length, 2);
  await f.queue.clear(); assert.equal(f.data.tasks.length, 0);
});
test('large batches group multiple episodes with explicit size limits and preserve all episodes', async () => {
  const f = fixture(); await f.queue.initialize();
  const many = Array.from({ length: 27 }, (_, index) => ({ episodeNumber: index + 1, title: `第${index + 1}集`, script: `[EN] A: Episode ${index + 1}.` }));
  await f.queue.import(many, settings); await f.queue.start();
  assert.deepEqual(f.calls.map(group => group.length), [12, 12, 3]);
  const group = nextBatchGroup(many.map((task, index) => ({ ...task, id: String(index), status: 'queued', settings, script: 'x'.repeat(29000) })));
  assert.equal(group.length, 2);
});
test('a failed matching request saves the available episode before stopping subsequent groups', async () => {
  let calls = 0;
  const f = fixture({
    groupLimits: () => ({ episodes: 1 }),
    analyze: async group => {
      calls++;
      return f.result(group).map(result => ({ ...result, haltReason: '选曲请求失败' }));
    },
  });
  await f.queue.initialize();
  await f.queue.import(episodes(), settings);
  await f.queue.start();
  assert.equal(calls, 1);
  assert.deepEqual(f.data.tasks.map(task => task.status), ['complete', 'queued', 'queued']);
  assert(f.data.tasks[0].result.analysis);
  assert.equal(f.queue.snapshot().progress.status, 'error');
});
test('manual DeepSeek jobs remain separate from automatic jobs for the same script', async () => {
  const f = fixture(); await f.queue.initialize();
  const one = [episodes()[0]];
  assert.equal(await f.queue.import(one, settings), 1);
  assert.equal(await f.queue.import(one, { ...settings, manualWeb: true }), 1);
  const tasks = f.queue.snapshot().tasks;
  assert.deepEqual(tasks.map(task => task.settings.manualWeb), [false, true]);
  assert.equal(nextBatchGroup(tasks).length, 1);
  await f.queue.start();
  assert.deepEqual(f.calls.map(group => group.length), [1, 1]);
});
test('pause discards late batch replies, preserves cards, and resume analyzes the group together', async () => {
  let finish, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const f = fixture({ analyze: async group => { entered(); await new Promise(resolve => { finish = resolve; }); return f.result(group); } });
  await f.queue.initialize(); await f.queue.import(episodes(), settings);
  const running = f.queue.start(); await started; f.queue.pause(); finish(); await running;
  assert.ok(f.queue.snapshot().tasks.every(task => task.status === 'paused' && task.result === null));
  assert.equal(f.queue.snapshot().running, false); assert.deepEqual(f.queue.snapshot().activeIds, []);
  const reloaded = fixture({ load: async () => f.data }); await reloaded.queue.initialize(); await reloaded.queue.start();
  assert.equal(reloaded.calls.length, 1); assert.ok(reloaded.data.tasks.every(task => task.status === 'complete'));
});
test('incomplete results and storage errors stop batch processing without advancing or losing input', async () => {
  const f = fixture({ analyze: async group => f.result(group).slice(1) });
  await f.queue.initialize(); await f.queue.import(episodes(), settings); await f.queue.start();
  assert.ok(f.data.tasks.every(task => task.status === 'error' && !task.result));
  const broken = fixture({ save: async () => { throw new Error('disk full'); } });
  await broken.queue.initialize(); await assert.rejects(broken.queue.import(episodes(), settings), /disk full/);
  assert.equal(broken.queue.snapshot().tasks.length, 0); assert.match(broken.queue.snapshot().error, /保存失败/);
});
const request = { episodes: episodes().map((episode, index) => ({ ...episode, id: `episode-${index}` })), tracks: [{ id: 'piano', title: '温暖钢琴' }, { id: 'strings', title: '悬疑弦乐' }] };
function reply(messages, requests) {
  const context = JSON.parse(messages[1].content); requests.push(context);
  if (context.episodes[0].script) return JSON.stringify({ episodes: context.episodes.map(episode => ({ id: episode.id, summary: `配乐 ${episode.title}`, keywords: ['钢琴'] })) });
  return JSON.stringify({ episodes: context.episodes.map(episode => ({ id: episode.id, matches: [{ id: 'piano', reason: '钢琴适合本集温暖的情绪', keywords: ['温暖'] }] })).reverse() });
}
test('all episodes share joint model requests and one bounded review and results are assigned by IDs, not answer order', async () => {
  const requests = [];
  const result = await analyzeBatchMusic(request, async messages => reply(messages, requests));
  assert.equal(requests.length, 3); assert.ok(requests.every(context => context.episodes.length === 3));
  assert.deepEqual(result.episodes.map(episode => episode.id), request.episodes.map(episode => episode.id));
  assert.equal(result.episodes[0].value.matches[0].id, 'piano');
  assert.ok(result.episodes.slice(1).every(episode => episode.value.matches.every(match => match.id !== 'piano')));
  const empty = []; const noMusic = await analyzeWithWeb('batch-library-match', { ...request, tracks: [] }, async messages => reply(messages, empty));
  assert.equal(empty.length, 1); assert.ok(noMusic.episodes.every(episode => !episode.value.matches.length));
});
test('recent music is excluded for three episodes and becomes available afterward', async () => {
  const make = episodeNumber => ({ ...request, episodes: [{ ...request.episodes[0], episodeNumber }], recentEpisodes: [{ episodeNumber: 1, trackIds: ['piano'] }] });
  const blocked = await analyzeBatchMusic(make(3), async messages => reply(messages, []));
  assert.ok(blocked.episodes[0].value.matches.every(match => match.id !== 'piano'));
  const available = await analyzeBatchMusic(make(4), async messages => reply(messages, []));
  assert.equal(available.episodes[0].value.matches[0].id, 'piano');
});
test('batch matching rejects omitted/duplicate episodes and invented tracks', async () => {
  for (const invalid of [{ episodes: [] }, { episodes: request.episodes.map(() => ({ id: 'episode-0', summary: 'x', keywords: ['钢琴'] })) }]) await assert.rejects(analyzeBatchMusic(request, async () => JSON.stringify(invalid)), /集数/);
  let calls = 0;
  const filtered = await analyzeBatchMusic(request, async messages => ++calls === 1 ? reply(messages, []) : JSON.stringify({ episodes: request.episodes.map(episode => ({ id: episode.id, matches: [{ id: 'invented', reason: 'fake' }] })) }));
  assert.equal(calls,3); assert.ok(filtered.episodes.every(e=>e.value.matches.length===0 && e.value.warning.includes('无效')));
  const raw = JSON.stringify({ episodes: request.episodes.map(episode => ({ id: episode.id, matches: [] })) });
  assert.equal(webTaskResult(raw, 'token', true), raw);
  assert.equal(webTaskResult(JSON.stringify({ xmTaskId: 'wrong', result: JSON.parse(raw) }), 'token'), null);
});

test('web batch matching uses short references and restores the exact local music IDs', async () => {
  const tracks = Array.from({ length: 48 }, (_, index) => ({ id: `local-track-${index}`, title: `悬疑配乐 ${index}` }));
  const input = { episodes: [{ id: 'episode-30', episodeNumber: 30, title: '第三十集', script: '女主发现秘密后遭到追赶。' }], tracks };
  const requests = [];
  const result = await analyzeWithWeb('batch-library-match', input, async messages => {
    const context = JSON.parse(messages[1].content);
    requests.push(context);
    if (requests.length === 1) return JSON.stringify({ episodes: [{ id: 'episode-30', summary: '女主发现秘密后遭到追赶。', keywords: ['悬疑'] }] });
    return JSON.stringify({ episodes: context.episodes.map(episode => ({ id: episode.id, matches: episode.candidates.slice(0, 5).map((track, index) => ({ [index % 2 ? 'id' : 'ref']: track.ref, reason: '发现秘密后遭到追赶，悬疑曲名契合紧张局面。' })), noMatchReason: '' })) });
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].episodes[0].candidates.length, 48);
  assert.ok(requests[1].episodes[0].candidates.every(track => /^M\d+$/.test(track.ref) && !('id' in track)));
  assert.equal(result.episodes[0].value.matches.length, 5);
  assert.ok(result.episodes[0].value.matches.every(match => tracks.some(track => track.id === match.id)));
});

test('web batch matching reports an invalid reference without accepting an invented track', async () => {
  const input = { episodes: [{ id: 'episode-30', episodeNumber: 30, script: '女主发现秘密。' }], tracks: [{ id: 'real-track', title: '悬疑配乐' }] };
  let calls = 0;
  const result = await analyzeWithWeb('batch-library-match', input, async messages => {
    calls++;
    if (calls === 1) return JSON.stringify({ episodes: [{ id: 'episode-30', summary: '女主发现秘密。', keywords: ['悬疑'] }] });
    const context = JSON.parse(messages[1].content);
    return JSON.stringify({ episodes: context.episodes.map(episode => ({ id: episode.id, matches: [{ ref: 'M999', reason: '悬疑曲名契合剧情。' }], noMatchReason: '' })) });
  });
  assert.equal(calls, 3);
  const value = result.episodes[0].value;
  assert.equal(value.matches.length, 0);
  assert.equal(value.matchStatus, 'invalid');
  assert.match(value.warning, /候选编号无效/);
});

test('non-DSH web analysis rotates episode windows of 60 and filters without shifting the next window', async () => {
  const tracks = Array.from({ length: 360 }, (_, index) => ({ id: `music-${index + 1}`, title: `悬疑配乐 ${index + 1}`, excluded: index === 0 }));
  for (const episodeNumber of [1, 2, 3, 4, 5, 6, 12]) {
    let calls = 0;
    const id = `ep-${episodeNumber}`;
    const result = await analyzeWithWeb('batch-library-match', { tracks, episodes: [{ id, episodeNumber, script: '警察循着脚印寻找证据。' }] }, async messages => {
      if (++calls === 1) return JSON.stringify({ episodes: [{ id, summary: '警察寻找证据', keywords: ['悬疑'] }] });
      const [{ candidates }] = JSON.parse(messages[1].content).episodes;
      const start = (episodeNumber - 1) % 5 * 60;
      assert.deepEqual(new Set(candidates.map(track => track.title)), new Set(tracks.slice(start, start + 60).filter(track => !track.excluded).map(track => track.title)));
      return JSON.stringify({ episodes: [{ id, matches: candidates.slice(0, 5).map(track => ({ ref: track.ref, reason: '警察循着脚印追查证据，悬疑配乐能衬托线索尚未揭晓的紧张感。' })) }] });
    }, { companyDsh: false });
    assert.equal(calls, 2);
    assert.equal(result.episodes[0].value.matches.length, 5);
  }
});

test('empty music selections advance beyond the first five windows, only for missing scenes', async () => {
  const seen = new Set();
  const tracks = Array.from({ length: 721 }, (_, i) => ({ id: `music-${i + 1}`, title: `配乐-${i + 1}` }));
  const batch = { tracks, segmented: true, episodes: [{ id: 'episode-1', episodeNumber: 1, script: '两人在雨夜重逢。\n警察循着脚印寻找证据。' }] };
  const stages = [];
  const result = await analyzeWithWeb('batch-library-match', batch, async (messages, stage) => {
    stages.push(stage);
    const id = 'episode-1';
    if (stages.length === 1) return JSON.stringify({ episodes: [{ id, summary: '先重逢，随后开始追查。', keywords: ['温暖'], segments: [
      { title: '雨夜重逢', startLine: 1, endLine: 1, summary: '两人在雨夜重逢。', keywords: ['温暖'] },
      { title: '追查证据', startLine: 2, endLine: 2, summary: '警察循着脚印寻找证据。', keywords: ['悬疑'] },
    ] }] });
    const [{ segments, candidates }] = JSON.parse(messages[1].content).episodes;
    assert.deepEqual(segments.map(segment => segment.id), stages.length === 2 ? ['segment-1', 'segment-2'] : ['segment-2']);
    const searching = segments.find(segment => segment.id === 'segment-2');
    for (const ref of searching.candidateRefs) {
      const title = candidates.find(track => track.ref === ref).title;
      assert(!seen.has(title), 'never repeat a previously checked track on the next page');
      seen.add(title);
    }
    return JSON.stringify({ episodes: [{ id, segments: segments.map(segment => {
      const matches = segment.id === 'segment-1' || stages.length === 7
        ? segment.candidateRefs.slice(0, 10).map(ref => ({ ref, reason: '曲名的情绪呼应本段剧情。' })) : [];
      return { id: segment.id, matches, noMatchReason: matches.length ? '' : '本批曲目情绪与追查情节不符。' };
    }) }] });
  }, { companyDsh: true });
  const [first, second] = result.episodes[0].value.segments;
  assert.equal(stages.length, 7);
  assert.match(stages.at(-1), /顺延匹配.*6\/7/);
  assert.equal(first.evaluated, 120);
  assert.equal(second.evaluated, seen.size);
  assert(seen.size >= 710 && seen.size <= 720, 'only the ten tracks already picked for the first scene can be skipped');
  assert.equal(second.matches.length, 10);
});

test('window search wraps once, skips excluded candidates, and reports exhaustion without repeats', async () => {
  const tracks = Array.from({ length: 125 }, (_, i) => ({ id: `music-${i + 1}`, title: `配乐-${i + 1}`, excluded: i >= 120 || i === 0 }));
  const id = 'episode-2', tried = [];
  const batch = { tracks, episodes: [{ id, episodeNumber: 2, script: '两人在雨夜重逢。' }], recentEpisodes: [{ episodeNumber: 1, trackIds: ['music-61'] }] };
  const result = await analyzeWithWeb('batch-library-match', batch, async (messages, stage) => {
    if (stage.startsWith('联合分析')) return JSON.stringify({ episodes: [{ id, summary: '两人重逢。', keywords: ['温暖'] }] });
    const [{ candidates }] = JSON.parse(messages[1].content).episodes;
    tried.push(new Set(candidates.map(track => track.title)));
    return JSON.stringify({ episodes: [{ id, matches: [], noMatchReason: '候选与重逢情绪不符。' }] });
  });
  assert.deepEqual(tried, [new Set(tracks.slice(61, 120).map(track => track.title)), new Set(tracks.slice(1, 60).map(track => track.title))]);
  const value = result.episodes[0].value;
  assert.equal(value.matchStatus, 'no-match');
  assert.equal(value.evaluated, 118);
  assert.match(value.noMatchReason, /已筛完 118 首/);
});

test('a provider failure during window search preserves already matched episodes', async () => {
  const tracks = Array.from({ length: 180 }, (_, i) => ({ id: `music-${i + 1}`, title: `配乐-${i + 1}` }));
  const episodes = [1, 2].map(episodeNumber => ({ id: `episode-${episodeNumber}`, episodeNumber, script: '两人在雨夜重逢。' }));
  let calls = 0;
  const result = await analyzeWithWeb('batch-library-match', { tracks, episodes }, async (messages, stage) => {
    calls++;
    if (stage.startsWith('联合分析')) return JSON.stringify({ episodes: episodes.map(({ id }) => ({ id, summary: '雨夜重逢', keywords: ['温暖'] })) });
    const payload = JSON.parse(messages[1].content);
    if (stage.startsWith('顺延匹配')) {
      assert.deepEqual(payload.episodes.map(item => item.id), ['episode-2']);
      throw new Error('已达到网页额度');
    }
    return JSON.stringify({ episodes: payload.episodes.map(({ id, candidates }, index) => ({
      id, matches: index ? [] : candidates.slice(0, 5).map(({ ref }) => ({ ref, reason: '呼应温暖的重逢。' })),
      noMatchReason: index ? '候选情绪不符。' : '',
    })) });
  });
  assert.equal(calls, 3);
  assert.match(result.haltReason, /已达到网页额度/);
  assert.equal(result.episodes[0].value.matches.length, 5);
  assert.equal(result.episodes[1].value.matchStatus, 'invalid');
});
test('one-shot batch punctuation protection does not change workspace settings or lose words', async () => {
  let text = ''; let tick;
  const guard = createPunctuationClipboard({ clipboard: { readText: () => text, writeText: value => { text = value; } }, schedule: fn => { tick = fn; return 1; }, cancel: () => {} });
  await guard.copy('One, two.\nThree...', { protect: true });
  assert.equal(text, 'One‚ two․\r\nThree․․․'); assert.equal(guard.status().clipboardProtected, false);
  await guard.configure(true, 'compatible');
  await guard.copy('Keep, ASCII.', { protect: false }); await tick();
  assert.equal(text, 'Keep, ASCII.'); assert.equal(guard.status().clipboardProtected, true);
  const long = Array.from({ length: 1500 }, (_, index) => `Line ${index}, señor.`).join('\n');
  const result = await guard.copy(long, { protect: true });
  assert.equal(result.copiedLines, 1500); assert.equal(restoreProtectedPunctuation(text).replace(/\r\n/g, '\n'), long);
});
test('Gemini API batch endpoint passes all episodes to both provider calls', async () => {
  const calls = [];
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const value = JSON.parse(raw); const answer = reply(value.messages, calls);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
  });
  const api = createServer((req, res) => handleApi(req, res).catch(error => { res.statusCode = error.status || 500; res.end(JSON.stringify({ error: error.message })); }));
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve)); await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${api.address().port}`;
    const response = await fetch(origin + '/api/script/batch-library-match', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ ...request, provider: { protocol: 'openai', baseUrl: `http://127.0.0.1:${provider.address().port}`, apiKey: 'fixture' }, model: 'gemini-test' }) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).episodes.length, 3); assert.equal(calls.length, 3);
  } finally { provider.closeAllConnections(); api.closeAllConnections(); await Promise.all([new Promise(resolve => provider.close(resolve)), new Promise(resolve => api.close(resolve))]); }
});
