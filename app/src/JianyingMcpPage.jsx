import { PlugsConnected, ArrowsClockwise, MagnifyingGlass, FilmStrip, ArrowSquareOut, Clock, FolderOpen, CaretLeft, CaretRight, WarningCircle, Scissors } from '@phosphor-icons/react/ssr';
import { LocalCutStudio } from './LocalCutStudio.jsx';

export function JianyingMcpNavIcon({ weight, ...props }) {
  return <PlugsConnected {...props} weight={weight || 'regular'} aria-hidden="true" />;
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const isCurrent = (project, item) => !!(project?.ready && item.id && project.projectId?.toLowerCase() === item.id.toLowerCase());
function duration(us) {
  if (!Number.isFinite(us) || us < 0) return '未知时长';
  const seconds = Math.floor(us / 1000000);
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
}

export function JianyingMcpPage({active,webActive,onNavigate}) {
  const [cut, setCut] = i.useState(false);
  return <div hidden={!active}>
    <div className="xm-mcp-tabs" role="group" aria-label="剪映工作台">
      <button type="button" aria-pressed={!cut} onClick={()=>setCut(false)}><FilmStrip size={18}/>草稿管理</button>
      <button type="button" aria-pressed={cut} onClick={()=>setCut(true)}><Scissors size={18}/>指令剪辑</button>
    </div>
    <McpDrafts active={active && !cut}/>
    <LocalCutStudio active={active && cut} webActive={webActive} onNavigate={onNavigate}/>
  </div>;
}

function McpDrafts({active}) {
  const [connection, setConnection] = i.useState(null);
  const [project, setProject] = i.useState(null);
  const [page, setPage] = i.useState(null);
  const [term, setTerm] = i.useState('');
  const [busy, setBusy] = i.useState('');
  const [error, setError] = i.useState('');
  const [pending, setPending] = i.useState(null);
  const lock = i.useRef(false);

  async function run(label, task) {
    if (lock.current) return;
    lock.current = true;
    setError(''); setBusy(label); setPending(null);
    try {
      const api = globalThis.blackObsidian?.jianyingMcp;
      if (!api) throw new Error('当前窗口未加载剪映 MCP，请从托盘退出并重启新版 XM剪辑台。');
      await task(api);
    } catch (err) {
      setError(err.message || '剪映连接失败，请检查本机剪映专业版。');
    } finally { lock.current = false; setBusy(''); }
  }

  function connect() {
    return run('检测连接器', async api => {
      setConnection(null);
      setConnection(await api({action:'status'}));
    });
  }
  i.useEffect(() => {
    if (active && !connection && !lock.current) connect();
    if (!active) setPending(null);
  },[active]);

  function readState() {
    return run('读取当前工程',async api => {
      setProject(null);
      const current = await api({action:'state'});
      setConnection(current); setProject(current);
    });
  }

  function list(query = term.trim(), cursors = ['']) {
    return run('读取草稿',async api => {
      const result = await api({action:'list', query, pageSize:10, cursor:cursors.at(-1)});
      setConnection(result);
      setPage({...result, query, cursors});
      if (cursors.length === 1) {
        setProject(null);
        setProject(await api({action:'state'}));
      }
    });
  }

  function open(item, confirmationId) {
    return run('打开草稿',async api => {
      let result;
      try {
        result = await api({action:'open', projectId:item.id, confirmationId});
        if (!result.needsConfirmation && !isCurrent(result, item)) throw new Error('尚未确认目标工程已打开。');
      } catch (err) {
        setProject(null);
        throw new Error((err.message || '未能打开草稿。') + ' 请重新读取当前工程。');
      }
      if (result.needsConfirmation) {
        setPending({item,confirmationId:result.confirmationId,message:result.message});
        return;
      }
      setConnection(result); setProject(result);
    });
  }

  if (!active) return null;
  const disabled = !!busy || !!pending;
  const pageNumber = page?.cursors.length || 1;
  return <section className="xm-mcp" aria-label="剪映 MCP" aria-busy={!!busy}>
    <div className="xm-mcp-bar">
      <div className="xm-mcp-meta" role="status">
        <PlugsConnected size={21} aria-hidden="true"/>
        <strong>{connection ? '连接器已连接' : busy ? '检测中' : '连接器未连接'}</strong>
        {connection && <span>v{connection.version} · {connection.toolCount} 个工具</span>}
      </div>
      <button type="button" disabled={disabled} onClick={connect}><ArrowsClockwise size={16}/>检测连接</button>
    </div>
    <div className="xm-mcp-current">
      <FilmStrip size={26} aria-hidden="true"/>
      <div>
        <small>当前工程</small>
        <strong>{project?.ready ? project.projectName : project ? '剪映未打开草稿' : '尚未读取'}</strong>
      </div>
      {project?.ready && <span className="xm-mcp-time"><Clock size={15}/>{project.timelineName || '主时间线'} · {duration(project.durationUs)}</span>}
      <button disabled={disabled} type="button" onClick={readState}><ArrowsClockwise size={16}/>{project ? '刷新工程' : '读取工程'}</button>
    </div>
    <div className="xm-mcp-list-head">
      <h2>本机多轨草稿 {page && <small>{page.totalMatched.toLocaleString('zh-CN')}</small>}</h2>
      <form onSubmit={event=>{event.preventDefault(); if(!disabled) list();}} role="search">
        <label><MagnifyingGlass size={17}/><input type="search" maxLength={256} aria-label="搜索草稿" placeholder="搜索草稿名称" disabled={disabled} value={term}
          onChange={event=>setTerm(event.target.value)}/></label>
        <button className="xm-mcp-primary" type="submit" disabled={disabled}>{term.trim() ? '搜索' : page ? '刷新列表' : '读取草稿'}</button>
      </form>
    </div>
    {busy && <p role="status" className="xm-mcp-notice">{busy}中…</p>}
    {error && <p role="alert" className="xm-mcp-notice"><WarningCircle size={18}/>{error}</p>}
    {pending && <div className="xm-mcp-confirm" role="alertdialog" aria-label="确认切换草稿">
      <strong>切换到「{pending.item.name}」？</strong>
      <p>{pending.message || '剪映将保存并关闭当前工程。'}</p>
      <div><button type="button" onClick={()=>setPending(null)} autoFocus>取消</button>
      <button className="xm-mcp-primary" type="button" onClick={()=>open(pending.item,pending.confirmationId)}>确认切换</button></div>
    </div>}
    {page?.query && <p className="xm-mcp-filter">“{page.query}” 的搜索结果 <button type="button" disabled={disabled} onClick={()=>{setTerm('');list('');}}>查看全部</button></p>}
    {page?.projects.length ? <>
      <table><thead><tr><th>草稿名称</th><th>最后修改</th><th>操作</th></tr></thead>
      <tbody>{page.projects.map(item=>{
        const current = isCurrent(project, item);
        return <tr key={item.id} aria-current={current ? 'true' : undefined}>
          <td><div><FilmStrip size={18}/><span>{item.name || '未命名草稿'}</span></div></td>
          <td>{item.updatedAt > 0 ? dateFormat.format(item.updatedAt) : '未知'}</td>
          <td>{current ? <strong>当前工程</strong> : <button type="button" disabled={disabled} aria-label={'打开 '+item.name} onClick={()=>open(item)}>打开<ArrowSquareOut size={15}/></button>}</td>
        </tr>;
      })}</tbody></table>
      <div className="xm-mcp-pages">
        <button type="button" title="上一页" aria-label="上一页" disabled={disabled || pageNumber===1} onClick={()=>list(page.query,page.cursors.slice(0,-1))}><CaretLeft size={16}/></button>
        <span>第 {pageNumber} 页</span>
        <button type="button" title="下一页" aria-label="下一页" disabled={disabled || !page.hasMore || !page.nextCursor} onClick={()=>list(page.query,[...page.cursors,page.nextCursor])}><CaretRight size={16}/></button>
      </div>
    </> : !busy && !error && <div className="xm-mcp-empty"><FolderOpen size={36}/>{page ? '未找到匹配的草稿' : '尚未读取本机草稿'}</div>}
  </section>;
}
