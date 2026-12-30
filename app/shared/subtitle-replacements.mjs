export const DEFAULT_SUBTITLE_REPLACEMENTS = Object.freeze([Object.freeze({ from: '死', to: 'S' })]);
export const SUBTITLE_REPLACEMENT_LIMIT = 100;
export const SUBTITLE_WORD_LIMIT = 80;

export function validateSubtitleReplacements(rules) {
  if (!Array.isArray(rules) || rules.length > SUBTITLE_REPLACEMENT_LIMIT) throw new Error('字幕替换最多可保存 100 条。');
  const seen = new Set();
  return rules.map((rule, index) => {
    const from = typeof rule?.from === 'string' ? rule.from.trim() : '';
    const to = typeof rule?.to === 'string' ? rule.to.trim() : '';
    if (!from || !to || from === to || from.length > SUBTITLE_WORD_LIMIT || to.length > SUBTITLE_WORD_LIMIT || /[\r\n]/.test(from + to))
      throw new Error('请检查第 ' + (index + 1) + ' 条规则。两个词都要填写且须不同，每项最多 80 字。');
    if (seen.has(from)) throw new Error('「' + from + '」有重复规则，请保留一条。');
    seen.add(from);
    return { from, to };
  });
}

export function subtitleReplacer(rules = DEFAULT_SUBTITLE_REPLACEMENTS) {
  const words = new Map(validateSubtitleReplacements(rules).map(({ from, to }) => [from, to]));
  if (!words.size) return text => text;
  // One pass over the original text. A longer match at the same position takes precedence.
  const pattern = [...words.keys()].sort((a, b) => b.length - a.length)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const expression = new RegExp(pattern, 'gu');
  return text => text.replace(expression, word => words.get(word));
}
