const LIMIT = 300;

export function MusicPromptRewrite({ job, queue, rewriting, running, drafts }) {
  const [keywords, setKeywords] = i.useState(() => drafts.get(job.id) ?? job.promptRevision?.keywords ?? '');
  const [error, setError] = i.useState(''), [notice, setNotice] = i.useState('');
  const active = rewriting === job.id;
  const submit = async event => {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      if (await queue.rewriteScenePrompt(job.id, keywords)) setNotice('本段新提示词已生成');
    }
    catch (err) { setError(err.message || '提示词生成失败，请重试。'); }
  };
  return <details className="bos-prompt-editor">
    <summary aria-label={`${job.title} · 自定义提示词`}><span>自定义提示词</span>{active && <small>正在生成…</small>}</summary>
    <form className="bos-prompt-rewrite" onSubmit={submit}>
      <textarea aria-label={`${job.title} · 配乐要求`} maxLength={LIMIT} rows={2} value={keywords}
        onChange={event => {
          const value = event.target.value;
          drafts.set(job.id, value);
          setKeywords(value);
        }} placeholder="例如：低音弦乐，情绪逐渐收紧，留出对白空间" disabled={active} />
      <div className="bos-prompt-rewrite-actions">
        <small>{keywords.length} / {LIMIT}</small>
        <button type="submit" className="bos-script-primary" disabled={!!rewriting || running || !keywords.trim()}>
          {active ? '正在生成…' : '重新生成提示词'}
        </button>
      </div>
      {error && <p role="alert" className="bos-script-warning">{error}</p>}
      {notice && <p role="status" className="bos-script-message">{notice}</p>}
    </form>
  </details>;
}
