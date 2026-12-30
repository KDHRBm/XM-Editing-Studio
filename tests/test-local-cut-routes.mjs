import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebAnalysis } from '../app/electron/web-ai-analysis.mjs';
import { createLocalCutPlanner } from '../app/native-host/local-cut-plan.mjs';

const request = { provider:'dsh', instruction:'速度变为1.2倍', duration:11, hasAudio:true, file:'private-video.mp4', path:'private-path' };
const local = { ...request, provider:'qwen' };

function setup(overrides = {}) {
  let clock = 0;
  const calls = [], states = [], web = [];
  const invoke = async (cmd, input) => {
    calls.push([cmd,input]);
    if (cmd === 'local-model-action') return { runtimeInstalled:true, models:['qwen3.5:4b'] };
    if (cmd === 'web-ai-action') return { entryUrl:'https://dsh.invalid/' };
    throw new Error('Unexpected command');
  };
  const analysis = createWebAnalysis({
    notify:state=>states.push(state),
    copy:async()=>{},
    driver:{ visible:()=>true, run:async (provider, input)=>{
      web.push([provider,input]);
      if (input.command==='fill') return {state:'filled'};
      if (input.command==='send') return {state:'sent'};
      return { texts:['{"xmTaskId":"wrong","result":{"speed":2}}', JSON.stringify({xmTaskId:input.token,result:{speed:1.2}})] };
    } },
    now:()=>clock, delay:async ms=>{ clock+=ms; }, ...overrides.host
  });
  const planner = createLocalCutPlanner({
    analysis, invoke, scanning:()=>false, nativeFetch:async()=>{ throw Error('Unexpected fetch'); }, ...overrides.planner
  });
  return { planner, analysis, calls, states, web };
}

test('DSH plan uses existing browser, isolated task id, one send and only explicit source facts', async()=>{
  const {planner, calls, states, web} = setup();
  const spec = await planner.plan(request);
  assert.equal(spec.speed,1.2);
  assert.deepEqual(calls,[['web-ai-action',{provider:'dsh', action:'config'}]]);
  assert.ok(web.every(([provider])=>provider==='dsh'));
  assert.equal(web.filter(([,input])=>input.command==='send').length,1);
  assert.equal(states[0].stage,'自动剪辑指令');
  assert.match(states[0].prompt,/速度变为1.2倍/);
  assert.doesNotMatch(states[0].prompt,/private/);
  assert.ok(states.some(x=>x?.message?.includes('剪辑方案')));
  assert.equal(states.at(-1),null);
  assert.equal(planner.active(),false);
});

test('unsupported DSH command reaches the parser without requiring a wrapped response',async()=>{
  const {planner} = setup({host:{driver:{
    visible:()=>true, run:async(_,input)=>{
      if(input.command==='read') return {texts:[JSON.stringify({xmTaskId:input.token,unsupported:true})]};
      return {state:input.command==='fill'?'filled':'sent'};
    }
  }}});
  await assert.rejects(planner.plan({...request, instruction:'按剧情剪辑'}),/剧情/);
});

test('manual import, cancellation and existing tasks are isolated',async()=>{
  let wake, waiting;
  const paused = new Promise(resolve=>{waiting=resolve;});
  const {planner,analysis} = setup({host:{driver:{visible:()=>false},delay:()=>new Promise(resolve=>{wake=resolve;waiting();})}});
  const pending = planner.plan(request);
  await paused;
  const {id} = analysis.snapshot();
  await assert.rejects(planner.plan(local),/中断/);
  await assert.rejects(analysis.action(id,'import','{"xmTaskId":"wrong","result":{"speed":2}}'),/完整 JSON/);
  await analysis.action(id,'import','{"speed":1.3}');
  wake();
  assert.equal((await pending).speed,1.3);
  const other = analysis.runCut('other-task-id',[{content:'other task'}]);
  await planner.cancel();
  assert.equal(analysis.snapshot().id,'other-task-id');
  await assert.rejects(planner.plan(request),/中断/);
  await analysis.action('other-task-id','import','{"black":true}');
  wake();
  assert.equal(await other,'{"black":true}');
});

test('DSH cancellation interrupts only this task, then releases the queue',async()=>{
  let ready;
  const started = new Promise(resolve=>{ready=resolve;});
  const {planner,analysis} = setup({host:{driver:{visible:()=>true, run:()=>new Promise(()=>ready())}}});
  const pending = planner.plan(request);
  await started;
  await planner.cancel();
  await assert.rejects(pending,/中断/);
  assert.equal(analysis.snapshot(),null);
  assert.equal(planner.active(),false);
});

test('Qwen prefers a downloaded local model and avoids sending the media path', async()=>{
  for (const model of ['qwen3.5:4b','qwen3.5:9b']) {
    const {planner, web} = setup({planner:{
      invoke:async()=>({runtimeInstalled:true,models:[model]}),
      nativeFetch:async(url, init)=>{
        const body = JSON.parse(init.body);
        assert.equal(url,'http://127.0.0.1:11435/api/chat');
        assert.equal(body.model,model);
        assert.equal(body.think,false);
        assert.equal(body.format,'json');
        assert.doesNotMatch(init.body,/private/);
        return Response.json({message:{content:'{"speed":1.2}'}});
      }
    }});
    assert.equal((await planner.plan(local)).speed,1.2);
    assert.equal(web.length,0);
  }
});

test('no cloud fallback on missing models, invalid configuration, busy scan, unknown provider or cancelled Qwen',async()=>{
  const {planner,web} = setup({planner:{invoke:async()=>({})}});
  await assert.rejects(planner.plan(local),/本地部署/);
  await assert.rejects(planner.plan(request),/公司入口/);
  await assert.rejects(planner.plan({...local, provider:'other'}),/请选择/);
  assert.equal(web.length,0);
  await assert.rejects(setup({planner:{scanning:()=>true}}).planner.plan(local),/扫描任务/);
  let started;
  const ready = new Promise(resolve=>{started=resolve;});
  const active = setup({planner:{nativeFetch:(_, {signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason)); started();
  })}});
  const pending = active.planner.plan(local);
  await ready;
  await active.planner.cancel();
  await assert.rejects(pending,/停止/);
  assert.equal(active.planner.active(),false);
  assert.equal(active.web.length,0);
});
