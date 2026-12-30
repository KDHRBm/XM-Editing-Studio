import { Plus, Trash } from '@phosphor-icons/react/ssr';
import { SUBTITLE_REPLACEMENT_LIMIT, SUBTITLE_WORD_LIMIT } from '../shared/subtitle-replacements.mjs';
import { saveSubtitleReplacements, subscribeSubtitleReplacements, subtitleReplacementRules } from './SubtitleReplacementStore.mjs';

export function useSubtitleReplacements() {
  return i.useSyncExternalStore(subscribeSubtitleReplacements, subtitleReplacementRules);
}

export function SubtitleReplacementEditor({ rules }) {
  const [draft, setDraft] = i.useState(null);
  const [error, setError] = i.useState('');
  const entries = draft ?? rules;
  const edit = entries => { setDraft(entries); setError(''); };
  const editWord = (index, field, value) => {
    edit(entries.map((entry, row) => row === index ? { ...entry, [field]: value } : entry));
  };
  const save = () => {
    try {
      saveSubtitleReplacements(entries);
      setDraft(null);
      setError('');
    } catch (error) {
      setError(error.name === 'QuotaExceededError' || error.name === 'SecurityError' ? '无法保存字幕替换规则，请检查本机存储。' : error.message);
    }
  };
  return <details className="bos-subtitle-replacements" onToggle={event => {
    if (!event.currentTarget.open) { setDraft(null); setError(''); }
  }}>
    <summary>中文字幕替换 <small>{rules.length} 条</small></summary>
    <div className="bos-subtitle-replacement-rows">
      {entries.map((entry, index) => <div className="bos-subtitle-replacement-row" key={index}>
        <label><span>查找词</span><input type="text" aria-label={'第 ' + (index + 1) + ' 条查找词'} maxLength={SUBTITLE_WORD_LIMIT} value={entry.from} onChange={event => editWord(index, 'from', event.target.value)} /></label>
        <label><span>替换为</span><input type="text" aria-label={'第 ' + (index + 1) + ' 条替换词'} maxLength={SUBTITLE_WORD_LIMIT} value={entry.to} onChange={event => editWord(index, 'to', event.target.value)} /></label>
        <button type="button" title="删除规则" aria-label={'删除第 ' + (index + 1) + ' 条规则'} onClick={() => edit(entries.filter((_, row) => row !== index))}><Trash size={17} /></button>
      </div>)}
    </div>
    {error && <p role="alert" className="bos-script-warning">{error}</p>}
    <div className="bos-script-actions">
      <button type="button" disabled={entries.length >= SUBTITLE_REPLACEMENT_LIMIT} onClick={() => edit([...entries, { from: '', to: '' }])}><Plus size={16} />添加规则</button>
      <button type="button" className="bos-script-primary" disabled={!draft} onClick={save}>保存替换规则</button>
    </div>
  </details>;
}
