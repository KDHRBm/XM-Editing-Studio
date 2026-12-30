import { batchSubtitleLines } from './batch-analysis.mjs';

const clean = text => text.normalize('NFKC').toLowerCase().replaceAll('死','s').replace(/[^\p{L}\p{N}]/gu,'');
const ms = value => Math.round(value * 1000) / 1000;

function timestamp(raw) {
  const m = raw.match(/^(?:(\d{1,3}):)?(\d{1,2}):([0-5]\d)(?:[.,](\d{1,3}))?$/);
  if (!m || (m[1] && +m[2] >= 60)) throw new Error('字幕时间码无效，请选择 SRT 或 VTT 字幕。');
  return +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + Number('0.' + (m[4] || 0));
}

function readCues(text) {
  if (typeof text !== 'string' || text.length > 3000000) throw new Error('字幕文件无效或过大，请按单集导入。');
  if (!text.trim()) return [];
  const lines = text.replace(/^\uFEFF/,'').split(/\r\n?|\n/).map(line=>line.trim());
  const cues = [];
  for (let i=0; i<lines.length; i++) {
    if (!lines[i].includes('-->')) continue;
    const times = lines[i].match(/^([\d:.,]+)\s*-->\s*([\d:.,]+)(?:\s+.*)?$/);
    if (!times) throw new Error('字幕第 '+(i+1)+' 行时间码无效。');
    const start = timestamp(times[1]), end = timestamp(times[2]);
    if (start >= end || start < (cues.at(-1)?.start || 0)) throw new Error('字幕时间码倒序或时长无效，请核对字幕。');
    const words = [];
    while (lines[i+1] && !lines[i+1].includes('-->')) {
      if (/^\d+$/.test(lines[i+1]) && lines[i+2]?.includes('-->') && words.length) break;
      words.push(lines[++i].replace(/<[^>]+>|\{\\[^}]*\}|&(?:nbsp|amp|lt|gt|quot|apos);/gi,''));
    }
    const keys = words.map(clean).filter(Boolean);
    cues.push({start,end,keys:[...new Set([...keys,keys.join('')].filter(Boolean))]});
  }
  if (!cues.some(cue=>cue.keys.length)) throw new Error('未找到带时间码的字幕，请选择 SRT 或 VTT。');
  return cues;
}

// Only assign a time if every maximum-weight ordered match agrees on its cue.
// This leaves repeated phrases unresolved when context cannot distinguish them.
function alignRows(rows,cues) {
  const result = new Map();
  const cols = cues.length + 1;
  if (!rows.length || !cues.length || rows.length * cols > 6000000) return result;
  const phrases = new Map();
  for (const [j,cue] of cues.entries()) {
    const add = (text,end)=>{
      if (!phrases.has(text)) phrases.set(text,[]);
      phrases.get(text).push({j,end});
    };
    for (const text of cue.keys) add(text,j+1);
    let joined = cue.keys.at(-1);
    for (let k=j+1; joined && k<cues.length && k<j+5 && cues[k].keys.length; k++) {
      joined += cues[k].keys.at(-1);
      add(joined,k+1);
    }
  }
  const best = new Int32Array((rows.length+1)*cols);
  const weight = row=>Math.min(row.key.length,40);
  function* matchesFor(row) {
    yield* phrases.get(row.key) || [];
    if (row.alternateKey && row.alternateKey !== row.key) yield* phrases.get(row.alternateKey) || [];
  }
  for (let i=rows.length-1; i>=0; i--) {
    const off = i*cols;
    const row = rows[i];
    for (const {j,end} of matchesFor(row)) {
      best[off+j] = Math.max(best[off+j], weight(row)+best[off+cols+end]);
    }
    for (let j=cols-2; j>=0; j--) {
      best[off+j] = Math.max(best[off+j],best[off+cols+j],best[off+j+1]);
    }
  }
  let prefix = new Int32Array(cols), next = new Int32Array(cols);
  for (const [i,row] of rows.entries()) {
    const off = (i+1)*cols;
    let optional = false;
    for (let j=0; j<cols; j++) {
      if (prefix[j]+best[off+j] === best[0]) { optional = true; break; }
    }
    next.set(prefix);
    const candidates = new Set();
    for (const {j,end} of matchesFor(row)) {
      const score = prefix[j]+weight(row);
      if (!optional && score+best[off+end] === best[0]) candidates.add(j);
      next[end] = Math.max(next[end],score);
    }
    if (candidates.size === 1) result.set(row, cues[candidates.values().next().value].start);
    for (let j=1; j<cols; j++) next[j] = Math.max(next[j],next[j-1]);
    [prefix,next] = [next,prefix];
  }
  return result;
}

export function alignScore(task, srtText = '', duration = 0, replacements) {
  const cues = readCues(srtText);
  const last = cues.reduce((t,cue)=>Math.max(t,cue.end),0);
  if (!duration && duration === 0) duration = last;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 14400)
    throw new Error('请提供有效的整集时长或导入带时间码的字幕，最长 4 小时。');
  if (last > duration+0.1) throw new Error('字幕超出整集时长，请检查集数与时间码。');
  duration = ms(duration);
  const parts = task.result?.segments?.length ? task.result.segments : [{}];
  const total = parts.length;
  if (total > 10 || duration < total*0.1-1e-8) throw new Error('配乐段数超限或整集时长过短。');
  const starts = [0];
  const evidence = [{text:'片头',matched:true}];
  if (total > 1) {
    const script = (task.script || '').replace(/\r\n?/g,'\n');
    const subtitleTask = {script,settings:{subtitleLanguage:task.settings?.subtitleLanguage || 'auto'}};
    const rawRows = batchSubtitleLines(subtitleTask, []);
    const finalRows = batchSubtitleLines(subtitleTask, replacements);
    const alignedRows = rawRows.length === finalRows.length && rawRows.every((row, index) => row.sourceLine === finalRows[index].sourceLine);
    const rows = rawRows.map((row, index) => ({
      ...row, key:clean(row.text), alternateKey:alignedRows ? clean(finalRows[index].text) : ''
    })).filter(row=>row.key);
    const times = alignRows(rows,cues);
    let prev = 0;
    for (let i=1; i<total; i++) {
      const {startLine,endLine} = parts[i];
      const section = rows.filter(row=>row.sourceLine>=startLine && row.sourceLine<=endLine);
      const anchor = section.find(row=>times.has(row));
      const time = times.get(anchor);
      if (time >= starts[prev]+0.1*(i-prev)-1e-8 && time <= duration-0.1*(total-i)+1e-8) {
        starts[i] = time;
        prev = i;
        evidence.push({text:anchor.text,matched:anchor===section[0]});
      } else evidence.push({text:section[0]?.text || '未找到对应台词',matched:false});
    }
    // Interpolate only missing boundaries between trusted timestamps.
    for (let a=0; a<total;) {
      let b = a+1;
      while (b<total && starts[b] == null) b++;
      for (let i=a+1; i<b; i++) starts[i] = ms(starts[a]+((starts[b] ?? duration)-starts[a])*(i-a)/(b-a));
      a = b;
    }
  }
  return {duration,starts:starts.map(ms),evidence,matched:evidence.filter(item=>item.matched).length,total};
}
