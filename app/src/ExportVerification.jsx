import { planExportVerification } from '../shared/export-verification.mjs';

const statuses = { missing: '缺文件', duplicate: '文件冲突', ready: '可读取', recent: '可能仍在写入', invalid: '无法读取', timeout: '读取超时' };

function readVideo(file, signal) {
  if (!file.size) return Promise.resolve({ status: 'invalid' });
  const player = document.createElement('video');
  player.muted = true;
  player.preload = 'auto';
  const url = URL.createObjectURL(file);
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      player.onloadeddata = player.onerror = null;
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const abort = () => finish(null);
    const timer = setTimeout(() => finish({ status: 'timeout' }), 7000);
    player.onloadeddata = () => {
      const { duration, videoWidth: width, videoHeight: height } = player;
      finish(Number.isFinite(duration) && duration > 0 && width && height
        ? { status: 'ready', duration, width, height } : { status: 'invalid' });
    };
    player.onerror = () => finish({ status: 'invalid' });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else player.src = url;
  });
}

function FileStatus({ slot }) {
  const { status, paths, duration, width, height } = slot;
  return <td data-result={status}>
    <strong>{statuses[status]}</strong>
    {status === 'ready' && <small>{duration.toFixed(1)} 秒 · {width} × {height}</small>}
    {paths.length === 1 && <small>{paths[0]}</small>}
    {paths.length > 1 && <details><summary>{paths.length} 个候选</summary><ul>{paths.map(path => <li key={path}>{path}</li>)}</ul></details>}
  </td>;
}

export function ExportVerification({ dualMode }) {
  const picker = i.useRef(null);
  const active = i.useRef(null);
  const [options, setOptions] = i.useState({ project: '', first: '1', last: '', dual: null });
  const [selection, setSelection] = i.useState(null);
  const [scan, setScan] = i.useState(null);
  const [progress, setProgress] = i.useState(null);
  const [notice, setNotice] = i.useState('');
  const [onlyIssues, setOnlyIssues] = i.useState(false);
  const dual = options.dual ?? dualMode;
  i.useEffect(() => () => active.current?.abort(), []);

  function update(name, value) {
    setOptions(previous => ({ ...previous, [name]: value }));
    setScan(null);
    setNotice('');
  }

  function chooseFiles(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    setSelection({ files, name: files[0]?.webkitRelativePath.split('/')[0] || '' });
    setScan(null);
    setNotice('');
  }

  async function verify(event) {
    event.preventDefault();
    if (active.current || !selection) return;
    setScan(null);
    setNotice('');
    const controller = new AbortController();
    try {
      const { rows, unassigned } = planExportVerification(selection.files, { ...options, dual });
      const kinds = dual ? ['main', 'clean'] : ['main'];
      const tasks = [];
      const results = rows.map(row => {
        const cells = { episode: row.episode };
        for (const kind of kinds) {
          const hits = row[kind];
          const cell = { status: hits.length ? 'duplicate' : 'missing', paths: hits.map(hit => hit.path) };
          cells[kind] = cell;
          if (hits.length === 1) tasks.push({ cell, file: hits[0].file });
        }
        return cells;
      });
      active.current = controller;
      const started = Date.now();
      let checked = 0;
      setProgress({ checked, total: tasks.length });
      for (let offset = 0; offset < tasks.length && !controller.signal.aborted; offset += 3) {
        await Promise.all(tasks.slice(offset, offset + 3).map(async ({ cell, file }) => {
          const result = started - file.lastModified < 5000
            ? { status: 'recent' } : await readVideo(file, controller.signal);
          if (result) Object.assign(cell, result);
        }));
        checked = Math.min(offset + 3, tasks.length);
        if (!controller.signal.aborted) setProgress({ checked, total: tasks.length });
      }
      if (!controller.signal.aborted) setScan({ rows: results, unassigned, dual });
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error.message || '验收失败。');
    } finally {
      if (!controller.signal.aborted) { active.current = null; setProgress(null); }
    }
  }

  const stop = () => { active.current?.abort(); active.current = null; setProgress(null); setNotice('已停止验收。'); };
  const hasIssue = row => row.main.status !== 'ready' || (scan.dual && row.clean.status !== 'ready');
  const issueCount = scan ? scan.rows.filter(hasIssue).length : 0;
  const visibleRows = scan ? (onlyIssues ? scan.rows.filter(hasIssue) : scan.rows) : [];

  return <details className="bos-jy-export-options bos-export-check">
    <summary>逐集成片验收</summary>
    <form onSubmit={verify}>
      <div className="bos-export-check-fields">
        <label><span>剧名（可选）</span><input value={options.project} disabled={!!progress} maxLength={120} onChange={event => update('project', event.target.value)} /></label>
        <label><span>起始集</span><input type="number" min="1" max="9999" required value={options.first} disabled={!!progress} onChange={event => update('first', event.target.value)} /></label>
        <label><span>结束集</span><input type="number" min="1" max="9999" required value={options.last} disabled={!!progress} onChange={event => update('last', event.target.value)} /></label>
        <label><span>验收版本</span><select value={dual ? 'dual' : 'single'} disabled={!!progress} onChange={event => update('dual', event.target.value === 'dual')}><option value="single">成片</option><option value="dual">成片＋无字幕</option></select></label>
      </div>
      <div className="bos-jy-toolbar">
        <input type="file" aria-label="成片输出目录" webkitdirectory="" multiple ref={picker} hidden onChange={chooseFiles} />
        <button type="button" disabled={!!progress} onClick={() => picker.current?.click()}>{selection ? '重新选择输出目录' : '选择输出目录'}</button>
        <button type="submit" className="bos-script-primary" disabled={!!progress || !selection}>开始验收</button>
        {progress && <button type="button" onClick={stop}>停止验收</button>}
        {selection?.name && <small className="bos-export-check-folder" title={selection.name}>{selection.name}</small>}
      </div>
    </form>
    {notice && <p className="bos-script-warning" role="status">{notice}</p>}
    {progress && <p role="status">正在读取文件 {progress.checked} / {progress.total}</p>}
    {scan && <>
      <div className="bos-jy-toolbar">
        <strong role="status">共 {scan.rows.length} 集 · {scan.rows.length - issueCount} 集通过 · {issueCount} 集需检查</strong>
        <label className="bos-export-check-filter"><input type="checkbox" checked={onlyIssues} onChange={event => setOnlyIssues(event.target.checked)} />仅看异常</label>
      </div>
      {visibleRows.length ? <div className="bos-jy-table" tabIndex={0} role="region" aria-label="逐集验收结果">
        <table aria-label="逐集验收结果"><thead><tr><th scope="col">集数</th><th scope="col">成片</th>{scan.dual && <th scope="col">无字幕版</th>}</tr></thead>
          <tbody>{visibleRows.map(row => <tr key={row.episode}><td>第 {row.episode} 集</td><FileStatus slot={row.main} />{scan.dual && <FileStatus slot={row.clean} />}</tr>)}</tbody></table>
      </div> : <p>当前范围没有异常集数。</p>}
      {!!scan.unassigned.length && <details><summary>{scan.unassigned.length} 个视频未识别出集号</summary>
        <ul>{scan.unassigned.slice(0, 40).map(path => <li key={path}>{path}</li>)}</ul>
        {scan.unassigned.length > 40 && <small>显示前 40 个文件</small>}
      </details>}
    </>}
  </details>;
}
