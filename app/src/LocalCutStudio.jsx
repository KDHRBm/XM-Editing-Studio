import { FileVideo, Plus, Stop, FolderOpen, Export, WarningCircle, Scissors, ArrowSquareOut, CheckCircle } from '@phosphor-icons/react/ssr';
import { buildCutPlan, parseLocalCut } from '../shared/local-cut.mjs';

const modes = { rules:'本地规则', qwen:'本地千问', dsh:'公司 DSH' };
const steps = {pick:'读取视频',plan:'解析指令',analyze:'检测剪辑点',render:'导出 MP4',reveal:'打开文件夹'};
const examples = ['去掉开头2秒','去掉结尾3秒','去掉黑屏','删除超过1秒的静音','1.2倍速','音量80%'];
function clockText(sec) {
  const ms = Math.round(sec*1000);
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
    .map(n=>String(n).padStart(2,'0')).join(':') + '.' + String(ms%1000).padStart(3,'0');
}

export function LocalCutStudio({active, webActive, onNavigate}) {
  const [source,setSource] = i.useState(null);
  const [mode,setMode] = i.useState('rules');
  const [instruction,setInstruction] = i.useState('');
  const [stage,setStage] = i.useState('');
  const [percent,setPercent] = i.useState(0);
  const [problem,setProblem] = i.useState('');
  const [plan,setPlan] = i.useState(null);
  const [output,setOutput] = i.useState(null);
  const [stopping,setStopping] = i.useState(false);
  const activeRun = i.useRef(null);
  const inWeb = i.useRef(webActive);
  const api = globalThis.blackObsidian;
  i.useEffect(()=>{ inWeb.current = webActive; },[webActive]);
  i.useEffect(()=>{
    if (!source || !api?.onLocalCutProgress) return;
    return api.onLocalCutProgress(event=>{
      if (event?.id === source.id && event.action === activeRun.current?.stage)
        setPercent(Math.max(0,Math.min(100,Math.round(event.percent))));
    });
  },[source,api]);

  function invalidate() {
    setPlan(null); setProblem(''); setOutput(null);
  }
  function edit(text) {
    invalidate(); setInstruction(text.slice(0,2000));
  }
  async function run(action,fn) {
    if (activeRun.current) return;
    const op = {stage:action, cancelled:false};
    activeRun.current = op;
    setStage(action); setProblem(''); setPercent(0);
    try {
      if (!api?.localCut) throw new Error('请从托盘退出剪辑台，重新启动新版程序。');
      await fn(op);
    } catch (error) {
      if (!op.cancelled) setProblem(error?.message || '处理失败，请检查视频和剪辑指令。');
    } finally {
      activeRun.current = null;
      setStage(''); setStopping(false);
    }
  }
  function pick() {
    return run('pick',async ()=>{
      const video = await api.localCut('pick');
      if (video) { invalidate(); setSource(video); }
    });
  }
  function preview() {
    return run('plan',async op=>{
      invalidate();
      let spec;
      if (mode === 'rules') spec = parseLocalCut(instruction,source);
      else {
        try {
          spec = await api.localCutPlan({provider:mode,instruction:instruction.trim(),duration:source.duration,hasAudio:source.hasAudio});
        } finally {
          if (mode === 'dsh' && inWeb.current) onNavigate('jianyingMcp');
        }
      }
      if (op.cancelled) return;
      const {black,silence,minBlack,minSilence} = spec;
      if (!source.hasAudio && (silence || spec.volume !== 1)) throw new Error('视频没有音轨，请去掉静音检测或音量指令。');
      let events = {};
      if (black || silence) {
        op.stage = 'analyze'; setStage('analyze'); setPercent(0);
        events = await api.localCut('analyze',{id:source.id,black,silence,minBlack,minSilence});
      }
      if (!op.cancelled) setPlan({...buildCutPlan(spec,source,events),spec});
    });
  }
  function render() {
    return run('render',async ()=>{
      const {ranges,speed,volume} = plan;
      const result = await api.localCut('render',{id:source.id,ranges,speed,volume});
      if (result) setOutput(result);
    });
  }
  async function stop() {
    const op = activeRun.current;
    if (!op || op.cancelled) return;
    op.cancelled = true; setStopping(true);
    try {
      if (op.stage === 'plan') await api.cancelLocalCutPlan();
      else await api.localCut('cancel',{id:source.id});
    } catch (error) {
      if (activeRun.current === op) { op.cancelled=false; setStopping(false); setProblem(error.message); }
    }
  }
  if (!active) return null;
  const busy = !!stage;
  const tracking = stage === 'analyze' || stage === 'render';
  const openDSH = ()=>window.dispatchEvent(new CustomEvent('xm-open-web-ai',{detail:'dsh'}));
  return <section className="xm-mcp xm-cut" aria-label="指令剪辑" aria-busy={busy}>
    <div className="xm-cut-source">
      <FileVideo size={25}/>
      <div><strong>{source?.name || '本机视频'}</strong>
        <small>{source ? [source.width+' × '+source.height,clockText(source.duration),source.hasAudio?'有音轨':'无音轨'].join(' · ') : '尚未选择素材'}</small>
      </div>
      <button type="button" onClick={pick} disabled={busy}><FolderOpen size={17}/>{source?'更换视频':'选择视频'}</button>
    </div>
    <div className="xm-cut-line">
      <strong>剪辑指令</strong>
      <div className="xm-cut-modes" role="group" aria-label="指令解析">
        {Object.entries(modes).map(([key,title])=><button key={key} type="button" aria-pressed={mode===key} disabled={busy}
          onClick={()=>{ if(mode!==key) { invalidate(); setMode(key); } }}>{title}</button>)}
      </div>
    </div>
    {mode === 'dsh' && <div className="xm-cut-info">
      <small>发送内容为指令、片长和有无音轨。视频留在本机，额度按公司规则计算。</small>
      <button type="button" onClick={openDSH}><ArrowSquareOut size={15}/>公司工作区</button>
    </div>}
    {mode === 'qwen' && <div className="xm-cut-info"><small>本机运行 · 无 API 费用</small>
      <button type="button" onClick={()=>onNavigate('localai')}><ArrowSquareOut size={15}/>本地部署</button></div>}
    <textarea rows={3} aria-label="剪辑指令" maxLength={2000} disabled={busy} value={instruction} onChange={e=>edit(e.target.value)}
      placeholder="去掉开头2秒，删除超过1秒的静音，1.2倍速"/>
    <div className="xm-cut-examples">{examples.map((text,index)=><button key={text} type="button"
      disabled={busy || instruction.includes(text) || instruction.length+text.length+1>2000 || (!!source && !source.hasAudio && [3,5].includes(index))}
      onClick={()=>edit([instruction.trim(),text].filter(Boolean).join('，'))}><Plus size={12}/>{text}</button>)}</div>
    <div className="xm-cut-line xm-cut-command">
      <small>本机处理 · 另存 MP4 · 不使用剪映积分</small>
      {!busy && <button className={plan ? '' : 'xm-mcp-primary'} type="button" disabled={!source || !instruction.trim()} onClick={preview}>
        <Scissors size={17}/>{mode==='dsh'?'发送至公司 DSH 并预览':'预览方案'}</button>}
      {busy && <div className="xm-cut-busy">
        <span role="status">{stopping?'正在停止':steps[stage]}{tracking?' '+percent+'%':'…'}</span>
        {(tracking || stage==='plan') && <button type="button" disabled={stopping} onClick={stop}><Stop size={15}/>停止</button>}
      </div>}
    </div>
    {tracking && <progress value={percent} max="100" aria-label={steps[stage]}/>}
    {problem && <p role="alert" className="xm-mcp-notice"><WarningCircle size={18}/>{problem}</p>}
    {plan && <div className="xm-cut-result">
      <div className="xm-cut-line">
        <strong>保留 {plan.ranges.length} 段 · 预计 {clockText(plan.duration)}</strong>
        <button type="button" className="xm-mcp-primary" disabled={busy} onClick={render}><Export size={17}/>确认并导出 MP4</button>
      </div>
      <div className="xm-cut-meta">
        <span>{plan.speed} 倍速</span>
        {source.hasAudio && <span>音量 {Number((plan.volume*100).toFixed(1))}%</span>}
        {plan.spec.black && <span>去黑屏 ≥ {plan.spec.minBlack} 秒</span>}
        {plan.spec.silence && <span>去静音 ≥ {plan.spec.minSilence} 秒</span>}
      </div>
      <div className="xm-cut-track" aria-label="原片保留区间">
        {plan.ranges.map(([a,b])=><span key={a} title={clockText(a)+' 至 '+clockText(b)}
          style={{left:(a/source.duration*100)+'%',width:((b-a)/source.duration*100)+'%'}}/>)}
      </div>
      {output && <div className="xm-cut-info" role="status">
        <div><strong><CheckCircle size={17}/>已导出 · {clockText(output.duration)}</strong><small>{output.path}</small></div>
        <button type="button" disabled={busy} onClick={()=>run('reveal',()=>api.localCut('reveal',{id:source.id}))}><FolderOpen size={16}/>查看成片</button>
      </div>}
      <details open={plan.ranges.length<=5}><summary>原片起止时间</summary>
        <ol>{plan.ranges.map(([a,b])=><li key={a}>{clockText(a)} 至 {clockText(b)}</li>)}</ol>
      </details>
    </div>}
  </section>;
}
