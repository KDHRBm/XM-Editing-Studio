import test from 'node:test';
import assert from 'node:assert/strict';
import { alignScore } from '../app/shared/batch-score-timing.mjs';

test('aligns original dialogue and custom-replaced subtitles to the same second', () => {
  const task = episode(['甲：先走吧。', '乙：老子不怕死。']);
  const rules = [{ from:'老子', to:'我' }, { from:'死', to:'亖' }];
  for (const cue of ['老子不怕死', '我不怕亖']) {
    const plan = alignScore(task,srt(['先走吧',cue]),8,rules);
    assert.deepEqual(plan.starts,[0,2.23]);
    assert.equal(plan.matched,2);
  }
});

function episode(lines,lang='zh') {
  return {script:['第1集',...lines].join('\n'),settings:{subtitleLanguage:lang},
    result:{segments:lines.map((_,i)=>({startLine:i+2,endLine:i+2}))}};
}
const srt = words=>words.map((line,i)=>
  (i+1)+'\r\n00:00:0'+(2*i)+',230 --> 00:00:0'+(2*i+1)+',200\r\n'+line).join('\r\n\r\n');

test('aligns Chinese and a split cue including punctuation and censored text',()=>{
  const task = episode(['小王：好吧。','小王：你不许死！','小王：不可思议！']);
  const plan = alignScore(task,srt(['好吧','你不','许S','<b>不可思议</b>']));
  assert.deepEqual(plan.starts,[0,2.23,6.23]);
  assert.equal(plan.duration,7.2);
  assert.equal(plan.matched,3);
  assert.equal(plan.total,3);
  assert.equal(alignScore(task,srt(['好吧','你不许死','不可思议']),8).matched,3);
});

test('reads bilingual WebVTT with cue settings and uses actual timeline duration',()=>{
  const task = episode(['[EN] MAY: Hurry up!','[EN] MAX: What is going on?'],'en');
  const plan = alignScore(task,'\uFEFFWEBVTT\n\n00:00.010 --> 00:01.010\nHurry up!\n\nscene2\n00:09.040 --> 00:11.020 align:center\n发生什么事了\nWhat is going on?',15);
  assert.deepEqual(plan.starts,[0,9.04]);
  assert.equal(plan.matched,2);
  assert.equal(plan.duration,15);
});

test('accepts repeated lines with context and flags equally likely alternatives',()=>{
  const task = episode(['小王：快点！','小王：等我。','小王：快点！']);
  assert.deepEqual(alignScore(task,srt(['快点','等我','快点'])).starts,[0,2.23,4.23]);
  const plan = alignScore(task,srt(['快点','等我','快点','快点']));
  assert.equal(plan.matched,2);
  assert.equal(plan.evidence[2].matched,false);
  assert.equal(alignScore(episode(['甲：好呀','乙：好呀']),srt(['好呀'])).matched,1);
});

test('interpolates missing dialogue and marks estimates',()=>{
  const task = episode(['甲：早上好','△他消失了','小王：不见了']);
  const plan = alignScore(task,srt(['早上好','不见了']),8);
  assert.deepEqual(plan.starts,[0,1.115,2.23]);
  assert.deepEqual(plan.evidence.map(x=>x.matched),[true,false,true]);
  assert.deepEqual(alignScore(task,'',9).starts,[0,3,6]);
  assert.equal(alignScore(task,'',9).matched,1);
  assert.equal(alignScore({result:{}},'',123).matched,1);
});

test('rejects invalid timings, missing duration and conflicting timeline',()=>{
  const task = episode(['小王：好啊','小王：等一下']);
  assert.throws(()=>alignScore(task,''),/时长/);
  assert.throws(()=>alignScore(task,'没有时间码',40),/时间码/);
  assert.throws(()=>alignScore(task,srt(['好啊','等一下']),1),/超出/);
  assert.throws(()=>alignScore(task,'00:01.010 --> 00:00.000\n好'),/倒序/);
  assert.throws(()=>alignScore(task,'00:81.010 --> 00:00.000\n好'),/无效/);
});
