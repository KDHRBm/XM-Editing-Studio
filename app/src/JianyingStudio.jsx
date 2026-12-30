import { isGeminiModel } from '../shared/script-score.mjs';
import { DEEPSEEK_SCAN } from '../shared/jianying-models.mjs';
import { usePanelCollapsed } from './PanelState.jsx';
import { WatermarkStudio } from './WatermarkStudio.jsx';
import { ExportVerification } from './ExportVerification.jsx';
import { VideoRepair } from './VideoRepair.jsx';

const stageInfo = [
  { id: 'export', number: '01', title: '批量导出', detail: 'AI 扫描草稿并顺序导出' },
  { id: 'subtitles', number: '02', title: '字幕工程', detail: '提取、整理与显示字幕' },
  { id: 'rename', number: '03', title: '批量改名', detail: '预览后批量执行' },
  { id: 'watermark', number: '04', title: '样片水印', detail: '本地批量处理视频' },
  { id: 'video-repair', number: '05', title: '视频修复', detail: '标准竖屏 9:16' },
];
const stages = stageInfo.map(item => item.id);

function ToolPanel({ id, number, title, detail, hiddenStage, children }) {
  const [collapsed, toggle] = usePanelCollapsed('jianying-' + id);
  const floating = new URLSearchParams(globalThis.location?.search || '').get('floating') === 'jianying';
  return <section className="bos-jy-panel" hidden={hiddenStage}><header><div><small>{number} / JIANYING</small><h3>{title}</h3><p>{detail}</p></div><button type="button" className="bos-panel-toggle" aria-expanded={!collapsed} aria-controls={'jy-' + id} onClick={toggle}>{collapsed ? '展开' : '收起'} {collapsed ? '⌄' : '⌃'}</button></header><div id={'jy-' + id} hidden={collapsed && !floating} className="bos-jy-panel-body">{children}</div></section>;
}
const waitsLabels = { open_draft: '打开草稿', export: '点击导出', confirm: '确认导出', popup_close: '收起至首页', close_btn: '关闭导出窗口', draft_close: '关闭草稿', hide_subtitles: '隐藏字幕后', export_clean: '无字幕版点击导出', confirm_clean: '无字幕版确认导出', clean_close_btn: '无字幕版关闭导出窗口' };
const exportModes = {
  return_home: { name: '收起至首页', detail: '后台继续渲染', waits: ['open_draft', 'export', 'confirm', 'popup_close'] },
  wait_close: { name: '等待完成', detail: '逐个完整渲染', waits: ['open_draft', 'export', 'confirm', 'close_btn', 'draft_close'] },
  dual_subtitle: { name: '成片＋无字幕两版导出 · 收起至首页', detail: '成片完成后隐藏字幕，再导出并收起', waits: ['open_draft', 'export', 'confirm', 'close_btn', 'hide_subtitles', 'export_clean', 'confirm_clean', 'popup_close'] },
  dual_wait_close: { name: '成片＋无字幕两版导出 · 等待完成', detail: '两版均导出完成后关闭草稿', waits: ['open_draft', 'export', 'confirm', 'close_btn', 'hide_subtitles', 'export_clean', 'confirm_clean', 'clean_close_btn', 'draft_close'] },
};
const empty = { queue: [], plan: [], logs: [], templates: [], waits: {}, ready: false, busy: false, status: '正在准备本地引擎…' };

function normalizeState(value) {
  const data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const objects = key => Array.isArray(data[key]) ? data[key].filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
  return { ...empty, ...data, queue: objects('queue'), plan: objects('plan'), templates: objects('templates'),
    logs: Array.isArray(data.logs) ? data.logs.filter(item => typeof item === 'string') : [],
    waits: data.waits && typeof data.waits === 'object' && !Array.isArray(data.waits) ? data.waits : {},
    resolution: Array.isArray(data.resolution) ? data.resolution : null,
    status: typeof data.status === 'string' ? data.status : empty.status };
}

function ToolDialog({ open, title, onCancel, children }) {
  const dialog = i.useRef(null);
  i.useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    else if (!open && node.open) node.close();
    return () => { if (node.open) node.close(); };
  }, [open]);
  return <dialog ref={dialog} className="bos-jy-modal bos-jy-native-dialog" aria-label={title} onCancel={event => { event.preventDefault(); onCancel(); }}><h3>{title}</h3>{children}</dialog>;
}

function DirectoryField({ label, value, disabled, onSave, onBrowse, placeholder }) {
  const [draft, setDraft] = i.useState(value || '');
  const dirty = i.useRef(false);
  i.useEffect(() => { if (!dirty.current) setDraft(value || ''); }, [value]);
  const save = async () => {
    if (!dirty.current) return;
    if (await onSave(draft)) dirty.current = false;
  };
  const paste = event => {
    const text = event.clipboardData?.getData('text');
    if (!text) return;
    event.preventDefault();
    const next = text.trim();
    dirty.current = true;
    setDraft(next);
    return onSave(next).then(saved => { if (saved) dirty.current = false; });
  };
  return <label><span>{label}</span><div className="bos-jy-path"><input aria-label={label} value={draft} disabled={disabled} placeholder={placeholder} onChange={event => { dirty.current = true; setDraft(event.target.value); }} onPaste={paste} onBlur={() => void save()} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void save(); } }} /><button type="button" disabled={disabled} onClick={onBrowse}>选择</button></div></label>;
}

function SubtitleReplacement({ locked, root, run }) {
  const [rule, setRule] = i.useState({ find: 'S', replacement: '亖', protectEnglish: true });
  const change = patch => setRule(current => ({ ...current, ...patch }));
  const valid = rule.find.trim() && rule.replacement && rule.find !== rule.replacement;
  return <section className="bos-jy-export-options">
    <h4>批量替换草稿字幕</h4>
    <div className="bos-jy-toolbar">
      <label><span>查找</span><input aria-label="字幕查找词" maxLength={100} value={rule.find} disabled={locked} onChange={event => change({ find: event.target.value })} /></label>
      <label><span>替换为</span><input aria-label="字幕替换词" maxLength={100} value={rule.replacement} disabled={locked} onChange={event => change({ replacement: event.target.value })} /></label>
      <label title="保留 SRT、SOS 等英文词中的 S"><input type="checkbox" checked={rule.protectEnglish} disabled={locked} onChange={event => change({ protectEnglish: event.target.checked })} /><span>保护英文单词</span></label>
    </div>
    <div className="bos-jy-toolbar">
      <button type="button" disabled={locked} onClick={() => setRule({ find: 'S', replacement: '亖', protectEnglish: true })}>使用 S → 亖 预设</button>
      <button type="button" className="bos-script-primary" disabled={locked || !root || !valid} onClick={() => run('replace_subtitle_text', rule)}>预览字幕替换</button>
    </div>
    <small>区分大小写。范围为上方所选草稿目录。预览可在剪映运行时查看，确认前请保存草稿并完全退出剪映。</small>
  </section>;
}

export function JianyingStudio({ active, providers, onNavigate }) {
  const floating = new URLSearchParams(globalThis.location?.search || '').get('floating') === 'jianying';
  const [floatingOpen, setFloatingOpen] = i.useState(false);
  const [visited, setVisited] = i.useState(active);
  const [stage, setStage] = i.useState(() => {
    const saved = localStorage.getItem('xm.jianying.stage');
    return stages.includes(saved) ? saved : 'export';
  });
  const [rawState, setState] = i.useState(empty);
  const state = normalizeState(rawState);
  const [error, setError] = i.useState('');
  const [pending, setPending] = i.useState(false);
  const activity = i.useRef({ generation: 0, pending: 0 });
  const [selected, setSelected] = i.useState(0);
  const [modelKey, setModelKey] = i.useState(() => localStorage.getItem('xm.jianying.model') || '');
  const [scanModelKey, setScanModelKey] = i.useState(() => localStorage.getItem('xm.jianying.scan-model') || 'gemini');
  const [folder, setFolder] = i.useState('');
  const [template, setTemplate] = i.useState('短剧名称_第1集');
  const [aiRename, setAiRename] = i.useState(false);
  const [waits, setWaits] = i.useState(null);
  const [waitsMode, setWaitsMode] = i.useState('return_home');
  const [templateName, setTemplateName] = i.useState('');
  const [englishChars, setEnglishChars] = i.useState(() => {
    const key = 'xm.jianying.subtitle.english-chars';
    const saved = localStorage.getItem(key);
    if (!localStorage.getItem('xm.jianying.subtitle.english-chars-calibrated')) {
      localStorage.setItem('xm.jianying.subtitle.english-chars-calibrated', '1');
      if (saved === null || saved === '24') {
        localStorage.setItem(key, '22');
        return 22;
      }
    }
    return Number(localStorage.getItem(key)) || 22;
  });
  const [chineseChars, setChineseChars] = i.useState(() => Number(localStorage.getItem('xm.jianying.subtitle.chinese-chars')) || 12);
  const [exportOptionsCollapsed, toggleExportOptions] = usePanelCollapsed('jianying-export-options');
  const api = globalThis.blackObsidian;
  const models = (Array.isArray(providers) ? providers : []).filter(provider => provider && Array.isArray(provider.models)).flatMap(provider => provider.models.filter(model => typeof model === 'string' && isGeminiModel(provider, model)).map(model => ({ key: provider.id + '::' + model, provider, model })));
  const connection = models.find(item => item.key === modelKey) || models[0];
  const localScan = scanModelKey === 'local';
  const scanConnection = localScan ? null : scanModelKey === DEEPSEEK_SCAN.key ? { ...DEEPSEEK_SCAN, fallbackGemini: connection ? { provider: connection.provider, model: connection.model } : null } : connection;
  const locked = pending || state.busy || state.recording || !!state.modal;
  const retryDraft = Number.isInteger(state.retryIndex) && state.retryIndex >= 0 ? state.queue[state.retryIndex] : null;
  const selectStage = next => {
    if (!stages.includes(next)) return;
    setStage(next);
    localStorage.setItem('xm.jianying.stage', next);
    document.querySelector('.main-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
  };
  i.useEffect(() => {
    const onStage = event => selectStage(event.detail);
    window.addEventListener('xm-jianying-stage', onStage);
    return () => window.removeEventListener('xm-jianying-stage', onStage);
  }, []);
  i.useEffect(() => { if (active) setVisited(true); }, [active]);
  i.useEffect(() => {
    if (floating) return;
    const update = value => setFloatingOpen(!!value?.panelOpen);
    const off = api?.onCompanionState?.(update);
    api?.companionAction?.('sync').then(update).catch(() => {});
    return () => off?.();
  }, [floating]);
  i.useEffect(() => {
    if (!visited || !api?.jianyingAction) return;
    let alive = true, timer;
    const poll = async () => {
      const generation = activity.current.generation;
      try {
        if (!activity.current.pending) {
          const value = await api.jianyingAction('status', {});
          if (alive && generation === activity.current.generation && !activity.current.pending) setState(value);
        }
      }
      catch (err) { if (alive && generation === activity.current.generation && !activity.current.pending) setError(err.message); }
      if (alive) timer = setTimeout(poll, 1500);
    };
    void poll(); return () => { alive = false; clearTimeout(timer); };
  }, [visited]);
  const perform = async fn => {
    activity.current.generation++; activity.current.pending++; setPending(true); setError('');
    try { await fn(); return true; }
    catch (err) { setError(err.message || '操作失败。'); return false; }
    finally { activity.current.generation++; activity.current.pending--; setPending(activity.current.pending > 0); }
  };
  const run = (action, args = {}) => perform(async () => {
    if (!api?.jianyingAction) throw new Error('此功能需要桌面版的本地引擎。');
    if (action === 'scan') args = { ...args, localScan };
    const selectedConnection = action === 'scan' ? scanConnection : connection;
    setState(await api.jianyingAction(action, args, selectedConnection ? {
      provider: selectedConnection.provider,
      model: selectedConnection.model,
      ...(action === 'scan' && selectedConnection.fallbackGemini ? { fallbackGemini: selectedConnection.fallbackGemini } : {}),
    } : undefined));
  });
  const choosePath = key => perform(async () => { const value = await api.chooseDirectory(state[key] || ''); if (value) setState(await api.jianyingAction('paths', { [key]: value })); });
  const savePath = (key, value) => perform(async () => { setState(await api.jianyingAction('paths', { [key]: value.trim().replace(/^"|"$/g, '') })); });
  const chooseFiles = () => perform(async () => { const files = await api.chooseJianyingFiles(); if (files) { setFolder(''); setState(await api.jianyingAction('files', { files })); } });
  return <section className="bos-script bos-jianying" hidden={!active} aria-label="JianYing-Ai-Pro">
    {floating ? <header className="bos-jy-float-header"><strong>剪映自动化 · 悬浮窗</strong><small>{state.status}</small></header> : <div className="bos-jy-overview"><div><span className="bos-script-eyebrow">JIANYING AI PRO</span><h2>剪映自动化与样片水印</h2><p>批量导出、字幕工程、文件命名与样片水印。</p></div><div><div className="bos-jy-view-switch" role="group" aria-label="显示位置"><button type="button" aria-pressed={!floatingOpen} onClick={() => api?.companionAction?.('panel', false)}>工作台</button><button type="button" aria-pressed={floatingOpen} onClick={() => api?.companionAction?.('panel', true)}>悬浮窗</button></div><span role="status">{state.status}</span><button type="button" onClick={() => run('stop')} disabled={!state.ready}>中断任务 · F10</button></div></div>}
    <nav className="bos-top-stage-bar bos-top-stage-bar-5" role="tablist" aria-label="剪映自动化功能">
      {stageInfo.map(item => <button type="button" role="tab" key={item.id} className={'bos-stage-tab' + (stage === item.id ? ' is-active' : '')} aria-selected={stage === item.id} onClick={() => selectStage(item.id)}><span className="bos-stage-num">{item.number}</span><span className="bos-stage-text"><strong>{item.title}</strong><small>{item.detail}</small></span></button>)}
    </nav>
    {floating && <div className="bos-jy-float-status"><div className="bos-jy-view-switch" role="group" aria-label="显示位置"><button type="button" onClick={() => api?.companionAction?.('focus-workbench')}>工作台</button><button type="button" aria-pressed="true">悬浮窗</button></div><button type="button" onClick={() => run('stop')} disabled={!state.ready}>中断 · F10</button></div>}
    {error && <p className="bos-script-alert" role="alert">{error}</p>}
    {state.notice && <p className="bos-script-message" role="status">{state.notice}</p>}
    <div className="bos-jy-panels">
      <ToolPanel id="export" number="01" title="批量导出" detail="识别剪映首页草稿，按所选模式连续导出。" hiddenStage={stage !== 'export'}>
        <label><span>草稿识别方式</span><select aria-label="草稿扫描模型" value={scanModelKey} disabled={locked} onChange={event => { setScanModelKey(event.target.value); localStorage.setItem('xm.jianying.scan-model', event.target.value); }}><option value="local">本地快速识别 · 无需 AI / API</option><option value="gemini">Gemini · 识别真实草稿名</option><option value={DEEPSEEK_SCAN.key}>DeepSeek · 官方网页版，无需 API</option></select></label>
        <div className="bos-jy-toolbar"><button type="button" disabled={locked || !state.ready} onClick={() => run('wizard')}>录制坐标 · F8</button><button type="button" disabled={locked || (!localScan && !scanConnection) || !state.ready} onClick={() => run('scan')}>{localScan ? '本地扫描草稿' : 'AI 扫描草稿'}</button>{localScan && <button type="button" disabled={locked || !state.ready || !state.localScanCached} onClick={() => run('scan', { reuseLocalScan: true })}>校验并复用坐标</button>}<button type="button" className="bos-script-primary" disabled={locked || !state.queue.length || !state.coordinatesReady} onClick={() => run('export', { index: selected })}>从所选草稿开始导出</button><button type="button" disabled={locked || !state.ready || retryDraft?.st !== '失败'} title={retryDraft?.st === '失败' ? '从失败步骤继续：' + retryDraft.name : '导出失败后可从失败步骤继续'} onClick={() => { setSelected(state.retryIndex); void run('export', { index: state.retryIndex, retry: true }); }}>尝试重试</button></div>
        <p className="bos-script-footnote">{state.guide || '首次使用需录制坐标。'} · 扫描时工作台会最小化，右下角显示进度。请展开剪映草稿首页或文件夹，露出完整缩略图与名称；{localScan ? '建议最大化并滚动到草稿列表，避开上方功能卡。本地模式只识别当前完整可见卡片，按行列编号，不读取真实草稿名；请核对行列和数量后导出。识别不全时切换 Gemini。' : scanModelKey === DEEPSEEK_SCAN.key ? 'DeepSeek 一次识别全窗口所有可见行列，无需显示草稿标题和数量。坐标校验失败时自动纠正一次。' : 'Gemini 先定位草稿区，再识别区内所有可见行列，请保留“本地草稿”标题或完整文件夹面包屑。坐标校验失败时自动纠正一次。'}扫描后请保持剪映窗口大小、显示缩放和草稿列表不变再导出。</p>
        {localScan && <small>本地坐标保存在此电脑。复用前重新截图核对窗口尺寸、缩放、列表布局、封面和名称区域；切换文件夹或滚动后若校验失败，请重新扫描。不会自动调用付费模型。</small>}
        {scanModelKey === DEEPSEEK_SCAN.key && <small>截图后直接使用“国内 AI”中已有的 DeepSeek 页面，复用登录账号，无需 API。坐标校验失败时会使用已配置的 Gemini 重新识别，可能消耗 Gemini 额度。按 F10 可中断；网页未自动发送时，可点击页面中的发送箭头。</small>}
        {state.recordingError && <p className="bos-script-alert" role="alert">{state.recordingError}</p>}
        <div className="bos-jy-table"><table><thead><tr><th>选择</th><th>草稿名称</th><th>状态</th></tr></thead><tbody>{state.queue.map((item, index) => <tr key={index} aria-selected={selected === index}><td><input type="radio" name="jy-draft" aria-label={'从草稿 ' + item.name + ' 开始'} checked={selected === index} onChange={() => setSelected(index)} /></td><td>{item.name}</td><td><span>{item.st}</span></td></tr>)}</tbody></table>{!state.queue.length && <p>打开剪映首页，扫描后在这里选择起始草稿。</p>}</div>
        <small>开启录制后，工作台最小化。鼠标放到目标按钮文字或图标中心，按下并松开 F8 记录，再手动点击该按钮进入下一步。{state.mode === 'dual_wait_close' ? '双版等待完成模式共八次 F8：导出 → 确认导出 → 成片完成后关闭导出界面 → 隐藏字幕 → 再次点击导出 → 确认导出 → 无字幕版完成后关闭导出界面 → 关闭草稿。隐藏图标请在字幕仍可见时录制；第七步等待无字幕版渲染完成，第八步先关闭导出界面再录制关闭草稿。' : state.mode === 'dual_subtitle' ? '双版收起模式共七次 F8：导出 → 确认导出 → 成片完成后关闭导出界面 → 隐藏字幕 → 再次点击导出 → 确认导出 → 收起至首页。隐藏图标请在字幕仍可见时录制。' : '等待完成模式依次按 F8 录制：导出 → 确认导出 → 关闭导出界面 → 关闭草稿，第四次 F8 后自动保存。第三步请等导出完成后录制，第四步请先关闭导出界面。收起至首页模式在该按钮出现时按第三次 F8 保存。'}按 F10 结束录制或导出运行；已提交给剪映的后台渲染会继续。导出期间保持剪映在前台，不滚动草稿列表；窗口大小或显示缩放改变后重新扫描和录制。</small>
        <section className="bos-jy-export-options">
          <header><div><h4>导出模式与参数</h4><small>{(exportModes[state.mode] || exportModes.return_home).name} · {(exportModes[state.mode] || exportModes.return_home).detail} · {state.templates.find(item => item.id === state.templateId)?.name || '尚未选择坐标模板'}</small></div><button type="button" className="bos-panel-toggle" aria-expanded={!exportOptionsCollapsed} aria-controls="bos-jy-export-options-body" onClick={toggleExportOptions}>{exportOptionsCollapsed ? '展开设置 ⌄' : '收起设置 ⌃'}</button></header>
          <div id="bos-jy-export-options-body" hidden={exportOptionsCollapsed} className="bos-jy-export-options-body">
        <label><span>导出模式</span><select aria-label="导出模式" value={state.mode || 'return_home'} disabled={locked || !state.ready} onChange={event => run('settings', { mode: event.target.value })}>{Object.entries(exportModes).map(([key, mode]) => <option key={key} value={key}>{mode.name} · {mode.detail}</option>)}</select></label>
        {['dual_subtitle', 'dual_wait_close'].includes(state.mode) && <p className="bos-script-footnote">先完成有字幕成片，再从时间轴左侧识别目标轨道，确认闭眼后导出无字幕版。{state.mode === 'dual_wait_close' ? '无字幕版渲染完成后关闭草稿返回首页。' : '无字幕版在剪映后台继续渲染。'}旧双版模板需重录。第 4 步录睁眼，第 5 步录第二次导出时同步采集闭眼。每集开始前字幕须可见。</p>}
        <label><span>坐标模板 · {state.resolution?.join(' × ') || '待检测'}</span><select value={state.templateId || ''} disabled={locked || !state.ready} onChange={event => run('select_template', { id: event.target.value })}><option value="" disabled>请先完成坐标录制</option>{state.templates.map(item => <option key={item.id} value={item.id}>{item.name}{exportModes[item.mode] ? ' · ' + exportModes[item.mode].name : ''}</option>)}</select></label>
        {state.templateId && <div className="bos-jy-toolbar"><input aria-label="模板新名称" maxLength={40} value={templateName} onChange={event => setTemplateName(event.target.value)} placeholder="模板新名称" /><button type="button" disabled={locked || !templateName.trim()} onClick={() => run('rename_template', { id: state.templateId, name: templateName })}>改名</button><button type="button" disabled={locked} onClick={() => run('delete_template', { id: state.templateId })}>删除模板</button></div>}
        <button type="button" disabled={locked || !state.ready} onClick={() => { setWaitsMode(state.mode); setWaits({ ...state.waits }); }}>调整等待时间参数</button>
        <label><span>失败自动重试次数</span><select aria-label="失败自动重试次数" disabled={locked || !state.ready} value={state.retryCount ?? 2} onChange={event => run('settings', { retryCount: Number(event.target.value) })}>{[0, 1, 2, 3, 4, 5].map(count => <option key={count} value={count}>{count === 0 ? '关闭自动重试' : count + ' 次'}</option>)}</select></label>
        <small>每集共用重试次数，间隔 2 秒，从失败步骤继续；达到次数后可点击“尝试重试”。F10 中断后不会重试。模式分别记忆模板与等待时间，选择模板会切换到对应模式。</small>
          </div>
        </section>
        <ExportVerification dualMode={state.mode === 'dual_subtitle' || state.mode === 'dual_wait_close'} />
      </ToolPanel>
      <ToolPanel id="subtitles" number="02" title="字幕工程" detail="提取字幕、统一字体或恢复字幕轨道显示。" hiddenStage={stage !== 'subtitles'}>
        <small>操作前请保存草稿。提取、统一字体、恢复显示、还原标点和拆分会自动关闭剪映。</small>
        <DirectoryField key={'draft:' + state.draftDir} label="剪映草稿根目录" value={state.draftDir || ''} disabled={locked} placeholder="粘贴草稿目录路径" onSave={value => savePath('draftDir', value)} onBrowse={() => choosePath('draftDir')} />
        <DirectoryField key={'output:' + state.subtitleOutput} label="字幕导出文件夹" value={state.subtitleOutput || ''} disabled={locked} placeholder="粘贴字幕导出路径" onSave={value => savePath('subtitleOutput', value)} onBrowse={() => choosePath('subtitleOutput')} />
        <div className="bos-jy-toolbar"><button type="button" disabled={locked || !state.draftDir} onClick={() => run('extract')}>提取字幕并隐藏轨道</button><button type="button" disabled={locked || !state.draftDir} onClick={() => run('fonts')}>统一 Noto Sans Bold 字体</button><button type="button" disabled={locked || !state.draftDir} onClick={() => run('unhide')}>恢复字幕显示</button></div>
        <SubtitleReplacement locked={locked || !state.ready} root={state.draftDir} run={run} />
        <section className="bos-jy-export-options"><h4>还原标准标点</h4><p>生成字幕后，将保护用的 ․ / ‚ 还原为标准 . / ,，省略号还原为 ...，避免替代字符引起句点单独换行。</p><div className="bos-jy-toolbar"><button type="button" disabled={locked || !state.ready || !state.draftDir} onClick={() => run('restore_punctuation')}>检查并还原标准标点</button></div><small>显示待处理草稿后确认执行，自动备份，保留字体、字号、时间轴及轨道显示状态。完成后重新打开草稿检查排版。支持选择单个草稿目录。</small></section>
        <section className="bos-jy-export-options"><h4>拆分长字幕</h4><p>估算达到四行的字幕，优先在中点附近的逗号后拆分，逗号留在前一条；没有合适逗号则在中点附近的空格拆。过长的部分继续拆分。</p><div className="bos-jy-toolbar"><label><span>英文每行字符（含空格）</span><input aria-label="英文每行字符" type="number" min="18" max="40" value={englishChars} disabled={locked} onChange={event => { setEnglishChars(event.target.value); localStorage.setItem('xm.jianying.subtitle.english-chars', event.target.value); }} /></label><label><span>中文每行字符</span><input aria-label="中文每行字符" type="number" min="8" max="25" value={chineseChars} disabled={locked} onChange={event => { setChineseChars(event.target.value); localStorage.setItem('xm.jianying.subtitle.chinese-chars', event.target.value); }} /></label><button type="button" disabled={locked || !state.ready || !state.draftDir || englishChars < 18 || englishChars > 40 || chineseChars < 8 || chineseChars > 25} onClick={() => run('split_long_subtitles', { englishChars: Number(englishChars), chineseChars: Number(chineseChars) })}>检查并拆分四行字幕</button></div><small>预览新增条数并确认后才修改草稿；自动备份并校验。按截图中的字号和字幕框调整每行字符数，剪映实际换行仍需在草稿中检查。</small></section>
        <small>11.6.5、11.7.5 草稿可通过本地字幕兼容组件提取，草稿版本保持不变；支持普通 JSON 和多时间线，写入前备份并校验。仅装有剪映 11.7.5 的电脑，请先把字幕兼容组件包安装到 XM剪辑台目录，无需回退剪映。字体操作需本机已安装 Noto Sans Bold。</small>
      </ToolPanel>
      <ToolPanel id="rename" number="03" title="批量改名" detail="先预览，再一次执行；保留扩展名并检查名称冲突。" hiddenStage={stage !== 'rename'}>
        <div className="bos-source-choice"><button type="button" aria-pressed={!aiRename} disabled={locked} onClick={() => { setAiRename(false); }}>按集数模板</button><button type="button" aria-pressed={aiRename} disabled={locked} onClick={() => { setAiRename(true); }}>AI 智能命名</button></div>
        <label><span>文件夹或单独选择文件</span><div className="bos-jy-path"><input aria-label="改名文件夹路径" value={folder} disabled={locked} onChange={event => { setFolder(event.target.value); setState(previous => ({ ...previous, plan: [] })); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void run('preview', { folder: folder.trim().replace(/^['"]|['"]$/g, ''), template, ai: aiRename }); } }} placeholder={state.fileCount ? '已选择 ' + state.fileCount + ' 个文件，或粘贴文件夹路径' : '粘贴文件夹路径，或选择文件夹'} /><button type="button" disabled={locked} onClick={() => perform(async () => { const value = await api.chooseDirectory(folder); if (value) { setFolder(value); setState(previous => ({ ...previous, plan: [] })); } })}>选择文件夹</button><button type="button" disabled={locked} onClick={chooseFiles}>选择文件</button><button type="button" disabled={locked || (!folder && !state.fileCount && !state.plan.length)} onClick={() => perform(async () => { setState(await api.jianyingAction('files', { files: [] })); setFolder(''); })}>清除列表</button></div></label>
        <label><span>命名模板</span><input maxLength={500} value={template} disabled={locked} onChange={event => setTemplate(event.target.value)} placeholder="例如：短剧名称_第1集" /></label>
        <div className="bos-jy-toolbar"><button type="button" disabled={locked || !state.ready || (aiRename && !connection)} onClick={() => run('preview', { folder: folder.trim().replace(/^['"]|['"]$/g, ''), template, ai: aiRename })}>{aiRename ? 'AI 生成预览' : '生成改名预览'}</button><button type="button" className="bos-script-primary" disabled={locked || !state.plan.length} onClick={() => run('rename')}>执行预览中的改名</button></div>
        <div className="bos-jy-table"><table><thead><tr><th>原文件名</th><th>新文件名</th></tr></thead><tbody>{state.plan.map((item, index) => <tr key={index}><td>{item.old_name}</td><td>{item.new_name}</td></tr>)}</tbody></table>{!state.plan.length && <p>改名方案会显示在这里，预览不会修改文件。</p>}</div>
      </ToolPanel>
      <ToolPanel id="settings" number="AI" title="模型连接" detail="复用已有 Gemini 连接，供草稿扫描和智能命名使用。" hiddenStage={stage !== 'export' && stage !== 'rename'}>
        <label><span>Gemini 模型</span><select value={connection?.key || ''} disabled={locked} onChange={event => { setModelKey(event.target.value); localStorage.setItem('xm.jianying.model', event.target.value); }}>{!models.length && <option value="">请先添加 Gemini 连接</option>}{models.map(item => <option key={item.key} value={item.key}>{item.model} · {item.provider.name}</option>)}</select></label>
        <button type="button" onClick={() => floating ? api?.companionAction?.('focus-workbench', 'providers') : onNavigate('providers')}>管理已有模型与连接 ↗</button>
        <small>无需再次填写 API Key。AI 扫描发送截图，AI 改名仅发送文件名；本地字幕工具和模板改名不调用 AI。</small>
      </ToolPanel>
      <ToolPanel id="video-repair" number="05" title="视频修复" detail="输出 1080 × 1920 · MP4 · 原音频" hiddenStage={stage !== 'video-repair'}>
        <VideoRepair active={active && stage === 'video-repair'} />
      </ToolPanel>
    </div>
    <WatermarkStudio active={active && stage === 'watermark'} />
    <details className="bos-jy-log" open><summary>任务日志 · {state.logs.length} 条</summary><pre>{state.logs.join('\n') || '操作开始后会在这里显示进度。'}</pre></details>
    {floating && <footer className="bos-jy-float-footer"><button type="button" onClick={() => api?.quickLaunch?.('launch').catch(error => setError(error.message))}>启动剪映</button><button type="button" onClick={() => api?.companionAction?.('focus-workbench')}>返回工作台</button></footer>}
    <ToolDialog open={active && !!waits} title={'等待时间 · ' + (exportModes[waitsMode] || exportModes.return_home).name} onCancel={() => { if (!pending) setWaits(null); }}>
      <div className="bos-jy-waits">{(exportModes[waitsMode] || exportModes.return_home).waits.map(key => <label key={key}><span>{waitsLabels[key]} / 秒</span><input type="number" min="0.1" max="600" step="0.1" disabled={pending} value={waits?.[key] ?? ''} onChange={event => setWaits(previous => ({ ...previous, [key]: event.target.value }))} /></label>)}</div>
      <div className="bos-jy-toolbar"><button type="button" disabled={pending} onClick={() => setWaits(null)}>取消</button><button type="button" disabled={pending} onClick={() => perform(async () => { setState(await api.jianyingAction('settings', { waits, waitsMode })); setWaits(null); })}>保存等待时间</button></div>
      {error && <p role="alert">{error}</p>}
    </ToolDialog>
    <ToolDialog open={active && !!state.modal} title={state.modal?.title || '确认操作'} onCancel={() => { if (!pending && state.modal) void run('modal', { id: state.modal.id, confirmed: false }); }}><p>{state.modal?.message}</p><div className="bos-jy-toolbar"><button type="button" disabled={pending} onClick={() => run('modal', { id: state.modal.id, confirmed: false })}>取消</button><button type="button" className="bos-script-primary" disabled={pending} onClick={() => run('modal', { id: state.modal.id, confirmed: true })}>确认执行</button></div></ToolDialog>
  </section>;
}
