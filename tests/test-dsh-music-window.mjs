import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeWithWeb } from '../app/shared/web-script-analysis.mjs';
import { createBatchAnalysisQueue } from '../app/shared/batch-analysis.mjs';
import { createDshRanking } from '../app/shared/dsh-candidates.mjs';
import { previousDshMusic } from '../app/shared/music-recommendation-policy.mjs';
import { needsMusicSupplement } from '../app/shared/batch-results.mjs';

const songs = n => Array.from({ length: n }, (_, i) => ({ id: 's' + i, title: '悬疑 ' + i }));
const ep = episodeNumber => ({ episodeNumber, id: 'e' + episodeNumber, script: '警察调查藏匿的证据，第' + episodeNumber + '集。' });
const reply = episodes => JSON.stringify({ episodes });
const result = (unit, candidates = unit.candidates, n = unit.remaining ?? 10) =>
  ({ id: unit.id, matches: candidates.slice(0, n).map(({ ref }) => ({ ref, reason: '警方正在搜寻证据，悬疑情绪适合铺垫未解的线索。' })) });
const plan = ({ id }) => ({ id, summary: '搜查证据，真相尚未揭晓。', keywords: ['悬疑'] });
const run = (body, choose, dsh = true) => analyzeWithWeb('batch-library-match', body, async (messages, stage) => {
  const data = JSON.parse(messages[1].content);
  if (stage.includes('关键词')) return reply(data.episodes.map(plan));
  return reply(choose(data.episodes, stage, messages[0].content));
}, { companyDsh: dsh });
const keys = value => value.matches.map(m => m.id);

test('DSH assigns ten choices to each episode, including all 50 in a rolling five, and releases episode one at six', async () => {
  const values = (await run({ tracks: songs(50), episodes: [1,2,3,4,5,6].map(ep) }, episodes => episodes.map(e => result(e)).reverse())).episodes.map(e => e.value);
  assert(values.every(v => v.recommendationTarget === 10 && v.matches.length === 10 && !needsMusicSupplement({ result:v, status:'complete' })));
  for (const start of [0,1]) assert.equal(new Set(values.slice(start, start + 5).flatMap(keys)).size, 50);
  assert.deepEqual(keys(values[0]).sort(), keys(values[5]).sort());
});

test('DSH filters duplicate lists from a stubborn model and supplements only the missing episodes', async () => {
  let calls = 0;
  const answer = await run({ tracks: songs(50), episodes: [5,1,3,2,4].map(ep) }, (episodes, stage, prompt) => {
    calls++;
    assert.match(prompt, /连续5集/);
    assert.doesNotMatch(prompt, /相邻三集|最多8首/);
    if (calls === 1) return episodes.map(e => result(e, [...e.candidates].sort((a,b) => a.title.localeCompare(b.title))));
    assert.equal(episodes.length, 4);
    assert(episodes.every(e => e.remaining === 10 && e.id !== 'e1' && e.candidates.length === 40));
    return episodes.map(e => result(e));
  });
  assert.equal(calls, 2);
  assert.equal(new Set(answer.episodes.flatMap(e => keys(e.value))).size, 50);
});

test('DSH honors saved names after reindexing, including episode +4, and still allows +5', async () => {
  const tracks = [{ id:'new', title:'Ａbc - Test.mp3' }, { id:'copy', title:'abc_test' }, ...songs(11)];
  const recentEpisodes = [{ episodeNumber:1, trackIds:['old'], trackNames:['ABC Test'] },
    { episodeNumber:9, trackIds:['s3'] }, { episodeNumber:10, trackIds:['s1'] }];
  const { episodes } = await run({ tracks, recentEpisodes, episodes:[ep(5)] }, rows => rows.map(e => result(e)));
  const ids = keys(episodes[0].value);
  assert.equal(ids.length, 10);
  assert(!ids.some(id => ['new','copy','s3'].includes(id)));
  assert(ids.includes('s1'));
});

test('DSH selects late directory matches ahead of unrelated titles and does not send paths', async () => {
  const tracks = Array.from({ length: 250 }, (_, i) => ({ id:'a'+i, title:'无关曲目 '+i }));
  for (const t of tracks.slice(-10)) t.relativePath = 'private/悬疑紧张/' + t.id + '.wav';
  const { episodes } = await run({ tracks, episodes:[ep(1)] }, rows => {
    assert.doesNotMatch(JSON.stringify(rows), /private|relativePath/);
    return rows.map(e => result(e));
  });
  assert.deepEqual(new Set(keys(episodes[0].value)), new Set(tracks.slice(-10).map(t => t.id)));
});

test('DSH partial lists get an additional ranked pool without replacing approved choices', async () => {
  let calls = 0;
  const first = new Set(), approved = [];
  const { episodes } = await run({ tracks:songs(241), episodes:[ep(1)] }, rows => {
    calls++;
    const pool = rows[0].candidates;
    if (calls === 1) {
      for (const song of pool) first.add(song.title);
      approved.push(...pool.slice(0,7).map(t => t.title.replace('悬疑 ', 's')));
    }
    if (calls === 3) assert(pool.every(song => !first.has(song.title)));
    return rows.map(e => result(e,e.candidates,calls === 1 ? 7 : calls === 2 ? 0 : e.remaining));
  });
  assert.equal(calls,3);
  assert.equal(keys(episodes[0].value).length,10);
  assert.deepEqual(keys(episodes[0].value).slice(0,7),approved);
});

test('DSH keeps a whole episode on supplement, recovers from a stale neighbor and reports a small library', async () => {
  const tracks = songs(11);
  const saved = { id:'e5', analysis:plan(ep(5)), matches:tracks.slice(0,9).map(t => ({ id:t.id,reason:'原有理由' })) };
  const body = { tracks, episodes:[ep(5)], recentEpisodes:[{ episodeNumber:1, trackIds:['s1','s2','s3'] }],
    operation:'supplement', previousEpisodes:[saved] };
  const { episodes } = await run(body, rows => rows.map(e => result(e)));
  const value = episodes[0].value;
  assert.deepEqual(new Set(keys(value)), new Set(['s0','s4','s5','s6','s7','s8','s9','s10']));
  assert.equal(value.matches[0].reason,'原有理由');
  assert(value.noMatchReason);
  assert(needsMusicSupplement({result:value,status:'complete'}));
});

test('DSH queue includes all segment choices across batches, on retry, and excludes other shows', async () => {
  const settings = { analyzerKey:'webai:dsh::公司 DSH', subtitleLanguage:'auto' };
  const calls = [];
  const queue = createBatchAnalysisQueue({
    load: async () => null, save: async () => {}, groupLimits: () => ({ episodes:1 }), extract: () => ['test'],
    analyze: async ([task], signal, recent) => {
      calls.push(recent);
      const matches = songs(20);
      return [{ id:task.id, value:{ analysis:plan(task), matches:[], segments:[{matches:matches.slice(0,10)},{matches:matches.slice(10)}] } }];
    },
  });
  await queue.initialize();
  await queue.import([ep(1), ep(5), ep(6)], settings);
  await queue.start();
  assert.deepEqual(calls[1][0].trackNames, songs(20).map(t=>t.title));
  assert.deepEqual(calls[2].map(row=>row.episodeNumber), [5]);
  const first = queue.snapshot().tasks[0];
  await queue.retry(first.id);
  await queue.start();
  assert.deepEqual(calls[3].map(row=>row.episodeNumber), [5]);
  const project = await queue.createProject('新剧');
  await queue.import([ep(5)], settings, project);
  await queue.start();
  assert.deepEqual(calls[4], []);
});

test('DSH covers the back of a large library even with hundreds of equally good early hits', () => {
  const tracks = songs(1200);
  const choose = createDshRanking(tracks, [], new Map(), () => 0.9);
  const ordered = choose(['悬疑']);
  assert(ordered.slice(0,120).some(t => Number(t.id.slice(1)) >= 900));
  assert.equal(new Set(ordered.map(t=>t.id)).size, 1200);
  assert.equal(ordered, choose(['悬疑']), 'pages share the same permutation within a run');
  const other = createDshRanking(tracks, [], new Map(), () => 0.4)(['悬疑']);
  assert.notDeepEqual(ordered.slice(0,120), other.slice(0,120));
});

test('DSH reanalysis of the same script rotates all ten, with no older result in the prompt', async () => {
  const tracks = songs(340);
  for (const batch of [true,false]) {
    let lastMusic = [];
    for (let i=0; i<3; i++) {
      const body = batch ? { tracks, episodes:[{ ...ep(1), lastMusic }] } : { tracks, script:ep(1).script, lastMusic };
      const output = await analyzeWithWeb(batch ? 'batch-library-match' : 'library-match',body, async (messages,stage) => {
        assert.doesNotMatch(messages[1].content, /lastMusic|旧分析文字/);
        const data = JSON.parse(messages[1].content);
        if (stage.includes('关键词')) return batch ? reply([plan(ep(1))]) : JSON.stringify(plan(ep(1)));
        const pool = batch ? data.episodes[0].candidates : data.musicTitles;
        assert.equal(pool.length,120);
        assert(pool.every(t=>!lastMusic.some(old=>old.title === t.title)));
        return batch ? reply([result(data.episodes[0])]) : JSON.stringify({matches:pool.slice(0,10).map(t=>({id:t.id,reason:'警察调查证据，悬疑营造未解的气氛。'}))});
      },{companyDsh:true});
      const value = batch ? output.episodes[0].value : output;
      assert.equal(value.matches.length,10);
      assert(!value.matches.some(m=>lastMusic.some(t=>t.id===m.id)));
      lastMusic = previousDshMusic({matches:value.matches.map(m=>({...m, title:tracks.find(t=>t.id===m.id).title,reason:'旧分析文字'}))});
    }
  }
});

test('other web models retain the original 8 maximum and three-episode rule', async () => {
  const { episodes } = await run({ tracks:songs(12), episodes:[ep(5)], recentEpisodes:[{episodeNumber:1,trackIds:['s0']}] },
    rows => rows.map(e=>result(e)), false);
  assert.equal(episodes[0].value.matches.length, 8);
  assert(keys(episodes[0].value).includes('s0'));
});
