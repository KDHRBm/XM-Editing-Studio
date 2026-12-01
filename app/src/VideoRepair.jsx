const empty = { rows: [], total: 0, running: false };
const labels = { preview: '待修复', skip: '已跳过', done: '已输出', failed: '失败' };

export function VideoRepair({ active }) {
  const api = globalThis.blackObsidian;
  const [source, setSource] = i.useState('');
  const [files, setFiles] = i.useState([]);
  const [output, setOutput] = i.useState('');
  const [state, setState] = i.useState(empty);
  const [busy, setBusy] = i.useState(false);
  const [error, setError] = i.useState('');

  i.useEffect(() => {
    if (!active || !api?.videoRepair) return;
    let stale = false;
    const off = api.onVideoRepair(value => { stale = true; setState(value); });
    api.videoRepair('status').then(value => { if (!stale) setState(value); })
      .catch(err => { if (!stale) setError(err.message); });
    return () => { stale = true; off(); };
  }, [active, api]);

  const perform = async operation => {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const locked = busy || state.running;
  const chooseFolder = (value, update) => perform(async () => {
    const folder = await api.chooseDirectory(value);
    if (folder) update(folder);
  });
  const updateSource = value => { setSource(value); setFiles([]); };
  const run = action => perform(async () => setState(await api.videoRepair(action, { source, files, output })));
  return <>
    <label><span>视频或文件夹</span><div className="bos-jy-path">
      <input aria-label="视频或文件夹路径" disabled={locked} value={source} onChange={event => updateSource(event.target.value)} placeholder={files.length ? '已选择 ' + files.length + ' 个视频' : '粘贴视频或文件夹的完整路径'} />
      <button type="button" disabled={locked || !api?.videoRepair} onClick={() => chooseFolder(source, updateSource)}>选文件夹</button>
      <button type="button" disabled={locked || !api?.videoRepair} onClick={() => perform(async () => {
        const selected = await api.chooseVideoRepairFiles();
        if (selected.length) { setSource(''); setFiles(selected); }
      })}>选视频</button>
    </div></label>
    <label><span>输出目录</span><div className="bos-jy-path">
      <input aria-label="视频修复输出目录" value={output} disabled={locked} placeholder="默认在源文件旁创建 _1080x1920" onChange={event => setOutput(event.target.value)} />
      <button type="button" disabled={locked || !api?.videoRepair} onClick={() => chooseFolder(output, setOutput)}>选择</button>
    </div></label>
    <div className="bos-jy-toolbar">
      <button type="button" disabled={locked || !api?.videoRepair || (!source.trim() && !files.length)} onClick={() => run('preview')}>检查画幅</button>
      <button type="button" className="bos-script-primary" disabled={locked || !api?.videoRepair || (!source.trim() && !files.length)} onClick={() => run('run')}>开始修复</button>
      {(state.running || busy) && <button type="button" disabled={!state.running} onClick={() => api.videoRepair('stop').catch(err => setError(err.message))}>停止</button>}
    </div>
    {error && <p className="bos-script-alert" role="alert">{error}{error.includes('FFmpeg') && <> <code>winget install --id Gyan.FFmpeg --exact</code></>}</p>}
    {!!state.total && <p role="status">{state.running ? '正在处理 ' + state.file : state.stopped ? '已停止' : '处理结束'} · {state.rows.length}/{state.total}{!state.running && ' · 输出 ' + state.rows.filter(row => row.status === 'done').length + ' · 失败 ' + state.rows.filter(row => row.status === 'failed').length}</p>}
    {!!state.rows.length && <div className="bos-jy-table"><table><thead><tr><th>视频</th><th>原尺寸</th><th>状态</th><th>结果</th></tr></thead>
      <tbody>{state.rows.map(row => <tr key={row.file}><td title={row.file}>{row.file.split(/[\\/]/).at(-1)}</td><td>{row.size || '—'}</td><td>{labels[row.status]}</td><td>{row.detail}{row.output && <><br />{row.output}</>}</td></tr>)}</tbody>
    </table></div>}
  </>;
}
