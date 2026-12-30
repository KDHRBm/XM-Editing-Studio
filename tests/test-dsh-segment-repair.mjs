import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeWithWeb } from '../app/shared/web-script-analysis.mjs';
import { createWebAnalysis } from '../app/electron/web-ai-analysis.mjs';

const episodes = [6, 7, 8, 9, 10].map(n => ({ id: `ep-${n}`, episodeNumber: n, title: `第${n}集`, script: `第${n}集嫌疑人藏起证据。\n警察开始追查线索。` }));
const moods = ['阴谋', '温暖', '悲伤', '快乐', '悬疑'];
const tracks = moods.flatMap((mood, group) => [...'abcdefghijkl'].map(letter => ({ id: `music-${group}-${letter}`, title: `${mood}-${letter}` })));
const body = { episodes, tracks, segmented: true, segmentCount: 3 };
const context = messages => JSON.parse(messages[1].content);
const summary = episode => ({ id: episode.id, summary: `${episode.id}隐瞒证据引发追查，需要悬疑音乐。`, keywords: [moods[Number(episode.id.split('-')[1]) - 6]] });
const plan = episode => ({ ...summary(episode), segments: [{ title: '隐瞒与追查', startLine: 1, endLine: 2, summary: '嫌疑人藏起证据，警方追查使危险逐步逼近。', keywords: summary(episode).keywords }] });
const reply = entries => JSON.stringify({ episodes: entries });
const matching = input => reply(input.episodes.map(episode => ({ id: episode.id, segments: episode.segments.map(segment => ({ id: segment.id, matches: segment.candidateRefs.map(ref => episode.candidates.find(track => track.ref === ref)).filter(track => track.title.includes(segment.keywords[0])).slice(0, 10).map(track => ({ ref: track.ref, reason: '藏匿证据引发追查，曲名的悬疑情绪适合承接线索未明与危险逼近的情节。' })) })) })));
const run = (ask, input = body, options = { companyDsh: true }) => analyzeWithWeb('batch-library-match', input, ask, options);

test('DSH episodes 6–10 without segments receive one plan correction before real music matching', async () => {
  const requests = [];
  const result = await run(async (messages, stage) => {
    const input = context(messages); requests.push({ input, stage });
    if (requests.length === 1) return reply(episodes.map(summary));
    if (requests.length === 2) {
      assert.match(stage, /补正.*1\/1/);
      assert.match(messages[0].content, /episodes.*segments/);
      assert.deepEqual(input.episodes.map(e => e.id), episodes.map(e => e.id));
      for (const episode of input.episodes) {
        assert.match(episode.validationError, /segments/);
        assert.equal(episode.totalLines, 2);
        assert.equal(episode.numberedScript.map(row => row.text).join('\n'), episodes.find(e => e.id === episode.id).script);
      }
      return reply(input.episodes.map(plan).reverse());
    }
    return matching(input);
  });
  assert.equal(requests.length, 3);
  assert.deepEqual(result.episodes.map(e => e.id), episodes.map(e => e.id));
  for (const episode of result.episodes) {
    assert.equal(episode.value.segments[0].matches.length, 10);
    assert(episode.value.matches.every(m => tracks.some(t => t.id === m.id) && /藏匿证据/.test(m.reason)));
  }
});

test('DSH preserves valid analyses and only corrects omitted or invalid episodes', async () => {
  let calls = 0;
  const result = await run(async messages => {
    const input = context(messages);
    if (++calls === 1) return reply(episodes.filter(e => e.id !== 'ep-8').map(e => {
      const value = plan(e);
      if (e.id === 'ep-7') value.segments[0].endLine = 1;
      if (e.id === 'ep-6') value.segments[0].title = '已通过的第六集方案';
      return value;
    }).reverse());
    if (calls === 2) {
      assert.deepEqual(input.episodes.map(e => e.id), ['ep-7', 'ep-8']);
      assert.match(input.episodes[0].validationError, /覆盖/);
      assert.match(input.episodes[1].validationError, /缺少.*结果/);
      return reply(input.episodes.map(plan).reverse());
    }
    assert.equal(input.episodes[0].segments[0].title, '已通过的第六集方案');
    return matching(input);
  });
  assert.equal(calls, 3);
  assert.equal(result.episodes[0].value.segments[0].title, '已通过的第六集方案');
});

test('DSH retains completed scenes after a failed review and resumes only missing music', async () => {
  const episode = episodes[0];
  const input = { ...body, episodes: [episode], tracks: [...tracks.slice(0, 12), ...tracks.slice(0, 12).map(t => ({ id: t.id + '-alt', title: t.title + ' alt' }))] };
  const planned = plan(episode);
  planned.segments = [
    { ...planned.segments[0], endLine: 1 },
    { ...planned.segments[0], title: '发现线索', startLine: 2 },
  ];
  let calls = 0;
  const interrupted = await run(async messages => {
    if (++calls === 1) return reply([planned]);
    if (calls === 3) throw new Error('网页连接中断');
    const answer = JSON.parse(matching(context(messages)));
    answer.episodes[0].segments[1].matches = [];
    return JSON.stringify(answer);
  }, input);
  const saved = interrupted.episodes[0].value;
  assert.equal(calls, 3);
  assert.equal(saved.segments[0].matches.length, 10);
  assert.equal(saved.segments[1].matchStatus, 'invalid');
  assert.match(interrupted.haltReason, /网页连接中断/);
  assert.match(saved.segments[1].noMatchReason, /网页连接中断/);
  let resumedCalls = 0;
  const resumed = await run(async (messages, stage) => {
    resumedCalls++;
    const payload = context(messages);
    assert.match(stage, /补充与纠正/);
    assert.deepEqual(payload.episodes[0].segments.map(segment => segment.id), ['segment-2']);
    return matching(payload);
  }, { ...input, operation: 'supplement', previousEpisodes: [{ id: episode.id, ...saved }] });
  assert.equal(resumedCalls, 1);
  assert.deepEqual(resumed.episodes[0].value.segments[0].matches, saved.segments[0].matches);
  assert.equal(resumed.episodes[0].value.segments[1].matches.length, 10);
});

test('DSH stops after one unsuccessful correction with the precise episode and field', async () => {
  let calls = 0;
  await assert.rejects(run(async messages => {
    calls++;
    const input = context(messages);
    if (calls === 1) return reply(episodes.map(e => e.id === 'ep-7' ? summary(e) : plan(e)));
    assert.deepEqual(input.episodes.map(e => e.id), ['ep-7']);
    return reply(input.episodes.map(summary));
  }), error => error.status === 400 && /补正后仍/.test(error.message) && /第7集.*ep-7.*episodes.*segments/.test(error.message) && !/最外层/.test(error.message));
  assert.equal(calls, 2);
});

test('DSH rejects ambiguous or foreign episode identities and does not retain them as valid results', async () => {
  for (const defect of ['duplicate', 'foreign', 'broken']) {
    let calls = 0;
    await assert.rejects(run(async messages => {
      calls++;
      const input = context(messages);
      assert.deepEqual(input.episodes.map(e => e.id), episodes.map(e => e.id));
      const values = episodes.map(plan);
      if (defect === 'duplicate') values[1].id = values[0].id;
      if (defect === 'foreign') values[1].id = 'ep-999';
      return defect === 'broken' ? '{broken' : reply(values);
    }), /补正后仍/);
    assert.equal(calls, 2, defect);
  }
});

test('DSH correction cannot replace an already accepted episode or swap results by array position', async () => {
  let calls = 0;
  await assert.rejects(run(async () => {
    if (++calls === 1) return reply(episodes.map(e => e.id === 'ep-7' ? summary(e) : plan(e)));
    return reply([plan(episodes[0])]);
  }), /第7集.*标识/);
  assert.equal(calls, 2);
});

test('DSH does not turn invalid line coverage into invented boundaries', async () => {
  for (const segments of [[], [{ ...plan(episodes[0]).segments[0], startLine: 2 }], [{ ...plan(episodes[0]).segments[0], endLine: 1 }]]) {
    let calls = 0;
    await assert.rejects(run(async () => { calls++; return reply([{ ...plan(episodes[0]), segments }]); }, { ...body, episodes: [episodes[0]] }), /补正后仍/);
    assert.equal(calls, 2);
  }
});

test('DSH transport failures and cancellations are never retried, including during correction', async () => {
  for (const failAt of [1, 2]) for (const message of ['网页分析已中断。', '连接断开']) {
    let calls = 0;
    const failure = Object.assign(new Error(message), { status: 400 });
    await assert.rejects(run(async () => {
      if (++calls === failAt) throw failure;
      return reply(episodes.map(summary));
    }), error => error === failure);
    assert.equal(calls, failAt);
  }
});

test('valid DSH plans still use two requests, and other webpage providers keep their behavior', async () => {
  let calls = 0;
  await run(async messages => ++calls === 1 ? reply(episodes.map(plan)) : matching(context(messages)));
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(run(async () => { calls++; return reply(episodes.map(summary)); }, body, { companyDsh: false }), /segments/);
  assert.equal(calls, 1);
});

test('DSH webpage host submits correction with a fresh task token and resumes matching once', async () => {
  let time = 0, sequence = 0;
  const sent = [], answers = new Map(), stages = [];
  const host = createWebAnalysis({ now: () => time, delay: async ms => { time += ms; }, uuid: () => `dsh-token-${++sequence}`, copy: () => {}, notify: task => { if (task) stages.push(task.stage); }, driver: {
    visible: () => true,
    run: async (_provider, command) => {
      if (command.command === 'fill') {
        const input = JSON.parse(command.prompt.split('\n\n').find(block => block.startsWith('{"musicRequirements":')));
        const answer = sequence === 1 ? reply(episodes.map(summary)) : sequence === 2 ? reply(input.episodes.map(plan)) : matching(input);
        answers.set(command.token, JSON.parse(answer));
        return { state: 'filled' };
      }
      if (command.command === 'send') { sent.push(command.token); return { state: 'sent' }; }
      return { texts: [JSON.stringify({ xmTaskId: 'old-task', result: { episodes: [] } }), JSON.stringify({ xmTaskId: command.token, result: answers.get(command.token) })], busy: false };
    },
  } });
  const result = await host.run({ id: 'dsh-plan-repair', provider: 'dsh', purpose: 'batch-library-match', input: body });
  assert.deepEqual(sent, ['dsh-token-1', 'dsh-token-2', 'dsh-token-3']);
  assert(stages.some(stage => /补正 5\/5 集剧情分段（1\/1）/.test(stage)));
  assert(result.episodes.every(episode => episode.value.matches.length === 10));
  assert.equal(host.snapshot(), null);
});
