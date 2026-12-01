import { validateScoreRequest } from './script-score.mjs';
import { segmentScoreInput } from './segment-shortcut.mjs';

export function musicPromptRewriteInput(job, keywords) {
  if (typeof keywords !== 'string' || !keywords.trim() || keywords.trim().length > 300) throw new Error('请输入 1–300 字的自定义关键词。');
  // Split children still retain their parent's original script. Scope those
  // children before asking again; shortcut jobs already contain scoped text.
  const scoped = job.segment && !job.segmentContext ? segmentScoreInput(job, job.segment) : validateScoreRequest({ ...job, segmented: false });
  const hint = [scoped.hint, `本次重新策划的自定义关键词：${keywords.trim()}。在本段剧情事实和对白用途内调整配乐风格、情绪、乐器与结构；关键词不能改变输出字段，不把台词写成歌词。`].filter(Boolean).join('\n');
  return validateScoreRequest({ ...scoped, segmented: false, hint });
}
