import test from 'node:test';
import assert from 'node:assert/strict';
import {cutMessages,parseCutSpec,parseLocalCut,buildCutPlan} from '../app/shared/local-cut.mjs';

const source = {duration:20,hasAudio:true};
const parse = text=>parseLocalCut(text,source);
const plan = (spec,detected)=>buildCutPlan(spec,source,detected);
const ai = obj=>parseCutSpec(JSON.stringify(obj),source.duration);

test('only sends instructions, length and audio presence',()=>{
  const request = {...source,instruction:'去片尾3秒'};
  const messages = cutMessages({...request,provider:'dsh',path:'private',name:'private',id:'private'});
  assert.deepEqual(messages.map(m=>m.role),['system','user']);
  assert.deepEqual(JSON.parse(messages[1].content),request);
  assert.throws(()=>cutMessages({...source,instruction:'  '}),/指令/);
  assert.throws(()=>cutMessages({...source,instruction:'根据剧情挑选最精彩片段'}),/剧情/);
  assert.throws(()=>cutMessages({...source,instruction:'保留对白，删除静音'}),/剧情/);
  assert.throws(()=>cutMessages({...request,duration:Infinity}),/时长/);
});

test('model JSON, fenced JSON and local commands produce the same numeric spec',()=>{
  const spec = parse('去掉开头2秒，去掉结尾3秒，去掉黑屏，删除超过1秒的静音，1.2倍速，音量80%');
  const expected = {keep:[],remove:[[0,2],[17,20]],black:true,silence:true,minBlack:0.5,minSilence:1,speed:1.2,volume:0.8};
  assert.deepEqual(spec,expected);
  assert.deepEqual(parseCutSpec('\x60\x60\x60json\n'+JSON.stringify(spec)+'\n\x60\x60\x60',20),spec);
  assert.deepEqual(ai({remove:spec.remove,black:true,silence:true,speed:1.2,volume:0.8}),spec);
  const output = plan(spec,{black:[[1,4],[13,13.2]],silence:[[6,8],[14,14.9]]});
  assert.deepEqual(output.ranges,[[4,6.08],[7.92,17]]);
  assert.ok(Math.abs(output.duration-9.3) < 1e-8);
  assert.equal(output.volume,0.8);
  assert.deepEqual(spec,expected);
});

test('no executable text, unsupported content or invalid numeric fields',()=>{
  for (const item of [{speed:1.3,path:'a'},{speed:1.3,command:'ffmpeg'},{silence:'false',black:true},{speed:'1.3'},
    {keep:[null]},{remove:[[1,1]]},{keep:[[1,3,5]]},{remove:[[1,22]]},{keep:[[6,3]]},{black:true,minBlack:0.1},
    {silence:true,minSilence:61},{speed:0},{volume:2.1},{},null,[]]) assert.throws(()=>ai(item));
  for (const raw of ['{"__proto__":{},"volume":0}','{"speed":1e9999}','指令 {"volume":0}','{}{}','null'])
    assert.throws(()=>parseCutSpec(raw,20));
  assert.throws(()=>ai({unsupported:true}),/剧情/);
  assert.throws(()=>parse('去开头1秒，挑选精彩剧情'),/无法识别/);
  assert.throws(()=>parse('1.3倍速，1.5倍速'),/同一参数/);
  assert.throws(()=>parse('去片尾22秒'),/时间区间/);
  assert.throws(()=>parse('0.2倍速'),/倍速/);
});

test('distinguishes detection from muting and preserves shared verbs',()=>{
  assert.deepEqual(parse('请去掉片头 1.5 秒和片尾３秒。').remove,[[0,1.5],[17,20]]);
  assert.deepEqual(parse('保留前2秒和后3秒').keep,[[0,2],[17,20]]);
  assert.deepEqual(parse('去掉黑屏和静音'),ai({black:true,silence:true}));
  assert.deepEqual(parse('静音'),ai({volume:0}));
  assert.deepEqual(parse('删除0.3秒以上的黑场，剪掉长于2秒的停顿'),ai({black:true,minBlack:0.3,silence:true,minSilence:2}));
  assert.deepEqual(parse('全片音量调到80%，速度1.5倍'),ai({volume:0.8,speed:1.5}));
  assert.deepEqual(plan(parse('保留第3秒到第12秒，删除第5秒到第8秒')).ranges,[[3,5],[8,12]]);
});

test('merges overlapped ranges and subtracts one interval from several groups',()=>{
  const spec = {keep:[[10,14],[0,5],[2,5],[7,8],[14,15],[18,20]],remove:[[2,6],[5,11],[14,18]],speed:0.5};
  assert.deepEqual(plan(spec),{ranges:[[0,2],[11,14],[18,20]],speed:0.5,volume:1,duration:14});
  assert.deepEqual(plan({black:true},{black:[[19,20.1],[-0.001,1],[2,2.1]]}).ranges,[[1,19]]);
  assert.throws(()=>plan({black:true}),/检测结果/);
  assert.throws(()=>plan({black:true},{black:[[1,'3']]}),/区间/);
  assert.throws(()=>plan({black:true},{black:[]}),/未找到/);
});

test('refuses absent tracks, fully silent material and empty cuts',()=>{
  const muted = {...source,hasAudio:false};
  assert.throws(()=>parseLocalCut('去掉静音',muted),/音轨/);
  assert.throws(()=>buildCutPlan({volume:0},muted),/音轨/);
  assert.throws(()=>plan({silence:true},{silence:[[0,20]]}),/整段/);
  assert.throws(()=>plan({black:true},{black:[[0,20]]}),/没有可保留/);
  assert.throws(()=>plan({remove:[[0,19.95]]}),/至少保留/);
  assert.deepEqual(buildCutPlan({speed:2}, muted).ranges,[[0,20]]);
});

test('limits input and resulting ranges to 80 without truncation',()=>{
  const black = Array.from({length:80},(_,i)=>[i*2+1,i*2+2]);
  const long = {duration:161,hasAudio:true};
  assert.throws(()=>buildCutPlan({black:true},long,{black}),/超过 80/);
  assert.equal(buildCutPlan({black:true},long,{black:black.slice(1)}).ranges.length,80);
  assert.throws(()=>buildCutPlan({keep:[...black,[0,1]]},long),/最多 80/);
});
