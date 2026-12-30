import { musicKeywordWeight } from './music-title-vocabulary.mjs';
// Broaden title retrieval before AI judges semantic suitability. Never synthesize a recommendation.
const families = [
  ['悲伤','伤感','悲痛','忧伤','哀伤','悲凉','失落','悲剧','sad','sadness','sorrow','melancholy','melancholic'],
  ['悬疑','紧张','压迫','诡异','惊悚','暗潮','阴谋','危机','恐惧','suspense','tension','tense','thriller','dark'],
  ['温暖','温柔','温馨','柔和','感动','治愈','亲情','温情','warm','gentle','tender','emotional'],
  ['浪漫','爱情','暧昧','甜蜜','爱意','romance','romantic','love'],
  ['愤怒','激烈','冲突','战斗','复仇','对峙','震撼','燃','action','angry','battle','epic'],
  ['轻松','欢快','开心','搞笑','喜剧','活泼','愉快','happy','playful','comedy','upbeat'],
  ['钢琴','piano'],['弦乐','小提琴','大提琴','strings','violin','cello'],['吉他','guitar'],['鼓','打击乐','drums','percussion'],
  ['电子','合成器','synth','electronic'],['黑帮','黑手党','豪门','mafia','gangster'],
];
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export { normalize as normalizeMusicText };
const includes = (text, term) => /\p{Script=Han}/u.test(term) ? text.includes(term) : ` ${text} `.includes(` ${term} `);
const titleFamily = text => normalize(text).replace(/\b\d+\b/g, '').trim();
export function scoreMusicCandidates(tracks, keywords, options = {}) {
  const emotionFirst = options.localModel || options.emotionFirst === true;
  const exact = [...new Set(keywords.map(normalize))];
  const expanded = new Set(exact.flatMap(word => word.split(' ').filter(word => word.length > 1)));
  for (const family of families) if (family.some(term => exact.some(word => includes(word, term)))) for (const term of family) expanded.add(term);
  let primary = emotionFirst ? exact.find(word => musicKeywordWeight(word) >= 4) : undefined;
  // A concrete action is more informative than the tension shared by a fight,
  // investigation, and office confrontation. Do not override grief or warmth.
  if (['紧张', '激烈', '压迫'].includes(primary)) primary = ['战斗', '打架', '追逐', '对峙'].find(word => exact.includes(word)) || primary;
  const primaryTerms = primary ? [primary, ...families.filter(family => family.some(term => includes(primary, term))).flat()] : [];
  const weights = new Map([...exact, ...expanded].map(word => [word, emotionFirst ? musicKeywordWeight(word) : 1]));
  const preferred = emotionFirst ? (options.customKeywords || []).map(normalize) : [];
  return tracks.map((track, index) => {
    const title = options.dshLabels?.get(track.id) ?? normalize(track.title);
    const weight = word => weights.get(word);
    const score = exact.reduce((sum, word) => sum + (includes(title, word) ? (30 + Math.min(word.length, 12)) * weight(word) : 0), 0)
      + [...expanded].reduce((sum, word) => sum + (includes(title, word) ? 4 * weight(word) : 0), 0);
    const primaryScore = primary && includes(title, primary) ? 2 : primaryTerms.some(term => includes(title, term)) ? 1 : 0;
    const preferenceScore = preferred.filter(word => includes(title, word)).length;
    return { track, index, score, primaryScore, preferenceScore, family: options.dshLabels ? undefined : titleFamily(track.title) };
  }).sort((a, b) => b.primaryScore - a.primaryScore || b.preferenceScore - a.preferenceScore || b.score - a.score || a.index - b.index);
}

export function batchCandidates(tracks, keywords, limit = 40, options = {}) {
  const scored = scoreMusicCandidates(tracks, keywords, options);
  // A small library can go directly to the model. Larger libraries keep title
  // diversity so numbered copies of one track cannot crowd out other moods.
  const selected = [], used = new Set(), groups = new Map();
  const add = item => { if (!used.has(item.track.id)) { selected.push(item.track); used.add(item.track.id); groups.set(item.family,(groups.get(item.family)||0)+1); } };
  for (const item of scored) if (item.score > 0 && selected.length < limit && (groups.get(item.family)||0) < 2) add(item);
  if (selected.length < limit) {
    const seenFamilies = new Set(groups.keys());
    const diverse = scored.filter(item => { if (used.has(item.track.id) || seenFamilies.has(item.family)) return false; seenFamilies.add(item.family); return true; });
    const slots = Math.min(limit - selected.length, diverse.length);
    for (let index = 0; index < slots; index++) add(diverse[Math.floor(index * diverse.length / slots)]);
  }
  if (tracks.length <= limit) for (const item of scored) add(item);
  // Numbered variants are real local files too. If diversity alone yields fewer
  // than five choices, keep enough candidates for the model to evaluate five.
  for (const item of scored) if (selected.length < Math.min(5, limit)) add(item);
  return selected.map(({id,title}) => ({id,title}));
}
