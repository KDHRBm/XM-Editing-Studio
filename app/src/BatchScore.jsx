import { MusicNotes, FolderOpen, ArrowsClockwise, FileText, Stop, Waveform, CaretDown } from '@phosphor-icons/react/ssr';
import { alignScore } from '../shared/batch-score-timing.mjs';
import { subtitleReplacementRules } from './SubtitleReplacementStore.mjs';
import { MusicDragButton } from './MusicDragButton.jsx';

const time = seconds => {
  const ms = Math.round(seconds*1000);
  return [Math.floor(ms/60000),Math.floor(ms/1000)%60].map(v=>String(v).padStart(2,'0')).join(':')+'.'+String(ms%1000).padStart(3,'0');
};
function seconds(raw) {
  const text = String(raw).trim();
  if (!/^(?:\d+:)?(?:\d+:)?\d+(?:\.\d+)?$/.test(text)) return NaN;
  return text.split(':').reduce((sum,field,index)=>index && +field>=60 ? NaN : 60*sum+Number(field),0);
}
async function readFile(file) {
  if (file.size > 4000000) throw new Error('字幕文件超过 4 MB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0]===255 && bytes[1]===254 ? 'utf-16le' : bytes[0]===254 && bytes[1]===255 ? 'utf-16be' : 'utf-8';
  let text;
  try { text = new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch { text = new TextDecoder('gb18030').decode(bytes); }
  if (!text.trim()) throw new Error('字幕文件为空。');
  return text;
}

export function BatchScore({task,catalog,disabled}) {
  const [open,setOpen] = i.useState(false);
  const [busy,setBusy] = i.useState('');
  const [error,setError] = i.useState('');
  const [progress,setProgress] = i.useState(0);
  const [project,setProject] = i.useState('');
  const [length,setLength] = i.useState('');
  const [timing,setTiming] = i.useState(null);
  const [starts,setStarts] = i.useState([]);
  const [choices,setChoices] = i.useState({});
  const [volume,setVolume] = i.useState(20);
  const [fade,setFade] = i.useState('0.5');
  const [reviewed,setReviewed] = i.useState(false);
  const [output,setOutput] = i.useState(null);
  const file = i.useRef(null), locked = i.useRef(false);
  const api = globalThis.blackObsidian;
  const parts = task.result.segments?.length ? task.result.segments : [task.result];
  const songs = i.useMemo(()=>new Map(catalog.tracks.map(t=>[t.id,t])),[catalog.tracks]);
  const tracks = parts.map((part,n)=>choices[n] ?? part.matches?.[0]?.id ?? '');
  const missing = tracks.some(id=>id && !songs.has(id));
  const ends = starts.slice(1).concat(length).map(seconds);
  const timeError = starts.some((s,n)=>!Number.isFinite(seconds(s)) || !Number.isFinite(ends[n]) || ends[n]-seconds(s)<0.099999 || ends[n]>14400);
  const uncertain = timing && timing.matched < timing.total;
  const invalid = !timing || timeError || missing || !tracks.some(Boolean) || !fade || +fade<0 || +fade>5 || (uncertain && !reviewed);
  const blocked = disabled || !!busy;
  i.useEffect(()=>{
    if (busy==='render') return api?.onBatchScoreProgress?.(e=>setProgress(e.percent));
  },[busy,api]);
  function reset() { setError(''); setOutput(null); }
  function apply(text,total,label) {
    const data = alignScore(task,text,total,subtitleReplacementRules());
    setLength(time(data.duration)); setStarts(data.starts.map(time)); setTiming({...data,label}); setReviewed(false);
  }
  async function run(type,fn) {
    if (locked.current) return;
    locked.current=true; setBusy(type); setError('');
    try { await fn(); }
    catch (err) { setError(err.message || '配乐处理失败。'); }
    finally { locked.current=false; setBusy(''); }
  }
  function loadProject() {
    return run('read',async ()=>{
      reset(); setTiming(null); setLength(''); setProject(''); setReviewed(false);
      if (!api?.jianyingMcp) throw new Error('未连接剪映，可导入 SRT 或填写整集时长。');
      const state = await api.jianyingMcp({action:'state'});
      if (!state.ready || !state.projectId || !(state.durationUs>0)) throw new Error('剪映未打开有效草稿，可导入字幕或填写时长。');
      const duration = state.durationUs/1e6;
      setProject(state.projectName); setLength(time(duration));
      if (parts.length===1) { apply('',duration,'当前草稿'); return; }
      let result;
      try {
        result = await api.jianyingMcp({action:'subtitles',projectId:state.projectId});
        if (!result?.srt || result.projectId!==state.projectId || Math.abs(result.durationUs-state.durationUs)>100000)
          throw new Error('草稿或时间线已变化，请重新读取。');
        apply(result.srt,duration,'草稿字幕');
      } catch (e) {
        apply('',duration,'按时长估算');
        throw e;
      }
    });
  }
  function render() {
    if (invalid || blocked) return;
    return run('render',async ()=>{
      setProgress(0);
      if (!api?.batchScore) throw new Error('请重启新版剪辑台。');
      const segments = tracks.map((libraryId,n)=>({libraryId,start:seconds(starts[n]),end:ends[n]}));
      const result = await api.batchScore('render',{title:task.title,volume:volume/100,fade:Number(fade),segments});
      if (result) setOutput(result);
    });
  }
  const label = timing ? timing.label+' · '+(parts.length===1?'整集':(timing.matched-1)+' / '+(parts.length-1)+' 处转场匹配') : '';
  return <section className="xm-score">
    <div className="xs-line">
      <button type="button" className="bos-script-primary" aria-expanded={open} disabled={!!busy || disabled} onClick={()=>{
        setOpen(!open); if (!open && !timing && !length) loadProject();
      }}><MusicNotes size={17}/>自动配乐<CaretDown size={13}/></button>
      <small>{open ? project || '未关联草稿' : parts.length+' 段 · 本地合成 WAV'}</small>
    </div>
    {open && <>
      <div className="xs-line xs-controls">
        <button type="button" disabled={blocked} onClick={loadProject}><ArrowsClockwise size={16}/>读取当前草稿</button>
        <button type="button" disabled={blocked} onClick={()=>file.current.click()}><FileText size={16}/>导入 SRT / VTT</button>
        <input type="file" hidden ref={file} accept=".srt,.vtt" onChange={event=>{
          const item=event.target.files?.[0]; event.target.value='';
          if (item) run('read',async ()=>{
            reset(); setTiming(null);
            apply(await readFile(item),length.trim()?seconds(length):0,item.name);
          });
        }}/>
        <label>总时长<input aria-label="整集时长" placeholder="分:秒 或秒数" value={length} disabled={blocked} onChange={event=>{
          reset(); setLength(event.target.value); setReviewed(false);
        }}/></label>
        {!timing && <button type="button" disabled={blocked || !length} onClick={()=>run('read',()=>apply('',seconds(length),'手动时长'))}>按时长分段</button>}
      </div>
      {busy==='read' && <small role="status">正在读取时间码…</small>}
      {error && <p role="alert" className="bos-script-warning">{error}</p>}
      {timing && <>
        <div className="xs-meta">{label}</div>
        <div className="xs-strip" aria-hidden="true">{!timeError && ends.map((end,n)=><span key={n} style={{flex:end-seconds(starts[n])}} data-muted={!tracks[n]}/>)}</div>
        {parts.map((part,n)=><div className="xs-row" key={n}>
          <div><strong>{n+1} · {part.title || '整集配乐'}</strong>
            <small data-check={!timing.evidence[n].matched}>{!timing.evidence[n].matched?'待复核 · ':''}{timing.evidence[n].text}</small></div>
          <label>起点<input aria-label={'第 '+(n+1)+' 段起点'} value={starts[n]} disabled={!n || blocked}
            onChange={e=>{reset();setReviewed(false);setStarts(starts.map((v,index)=>index===n?e.target.value:v));}}/></label>
          <select aria-label={'第 '+(n+1)+' 段曲目'} value={tracks[n]} disabled={blocked} onChange={event=>{reset();setChoices({...choices,[n]:event.target.value});}}>
            {(part.matches||[]).map((m,k)=><option key={m.id} value={m.id} disabled={!songs.has(m.id)}>{k+1}. {songs.get(m.id)?.title || m.title || '原曲'}{songs.has(m.id)?'':'（未连接）'}</option>)}
            <option value="">此段留白</option>
          </select>
        </div>)}
        {missing && <p className="bos-script-warning">原曲库未连接，请重新连接、换曲或选择留白。</p>}
        {timeError && <p className="bos-script-warning">请按时间顺序填写起点和总时长，每段至少 0.1 秒，最长 4 小时。</p>}
        {uncertain && <label className="xs-check"><input type="checkbox" checked={reviewed} disabled={blocked} onChange={e=>setReviewed(e.target.checked)}/>已核对估算的转场时间</label>}
        <div className="xs-line xs-settings">
          <label>音量<input type="range" min="1" max="100" value={volume} disabled={blocked} onChange={e=>{reset();setVolume(+e.target.value);}}/>{volume}%</label>
          <label>淡入淡出<input type="number" min="0" max="5" step="0.1" value={fade} disabled={blocked} onChange={e=>{reset();setFade(e.target.value);}}/>秒</label>
          {busy==='render' ? <button type="button" onClick={()=>api.batchScore('cancel').catch(e=>setError(e.message))}><Stop size={16}/>停止 · {progress}%</button> :
            <button className="bos-script-primary" type="button" disabled={blocked || invalid} onClick={render}><Waveform size={16}/>生成整集音轨</button>}
        </div>
        {output && <div className="xs-output" role="status">
          <strong>已生成 · {time(output.duration)} · 从 00:00 开始</strong>
          <small>{output.path}</small>
          <div className="xs-line">
            <MusicDragButton key={output.path} filePath={output.path}/>
            <button type="button" disabled={blocked} onClick={()=>run('reveal',()=>api.batchScore('reveal',{path:output.path}))}><FolderOpen size={16}/>打开文件夹</button>
          </div>
        </div>}
      </>}
    </>}
  </section>;
}
