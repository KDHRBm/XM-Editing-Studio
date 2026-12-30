import { scoreMusicCandidates, normalizeMusicText } from './batch-candidates.mjs';
import { musicDirectoryTags } from './music-title-vocabulary.mjs';
import { DSH_EPISODE_WINDOW, DSH_MUSIC_TARGET } from './music-recommendation-policy.mjs';

// Re-indexed copies may have different IDs. Keep numbered variants distinct.
export const dshTitle = title => normalizeMusicText(title.replace(/\.(?:mp3|flac|wav|aac|ogg|m4a)$/i, '')) || title.trim();

// Break equal-score ties across the entire library. Every third slot can
// surface a different arrangement from the same mood and preference tier.
function variedOrder(ranked, random) {
  const result = [];
  for (let start = 0; start < ranked.length;) {
    const first = ranked[start];
    let end = start + 1;
    while (end < ranked.length && first.primaryScore === ranked[end].primaryScore &&
      first.preferenceScore === ranked[end].preferenceScore && (first.score > 0) === (ranked[end].score > 0)) end++;
    const pool = ranked.slice(start, end);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const best = [...pool].sort((a, b) => b.score - a.score);
    const used = new Set();
    let top = 0, alternate = 0;
    while (used.size < pool.length) {
      while (used.has(best[top])) top++;
      while (used.has(pool[alternate])) alternate++;
      const item = used.size % 3 === 2 && first.primaryScore ? pool[alternate] : best[top];
      used.add(item);
      result.push(item.track);
    }
    start = end;
  }
  return result;
}

// Cache one permutation per analysis, so the next page never repeats a track.
// Hold out the last result on a rerun, with a fallback for short libraries.
export function createDshRanking(tracks, customKeywords, previous = new Map(), random = Math.random) {
  const labels = new Map(tracks.map(track => [track.id, normalizeMusicText([track.title, ...musicDirectoryTags(track)].join(' '))]));
  const cache = new Map();
  return (keywords, episodeNumber = 1) => {
    const prior = previous.get(episodeNumber) || [];
    // When there are barely enough tracks for five full lists, sharing a
    // ranking makes the round-robin allocation reproducible across the group.
    const separate = prior.length > 0 || tracks.length > DSH_MUSIC_TARGET * DSH_EPISODE_WINDOW;
    const key = JSON.stringify([keywords, separate ? episodeNumber : 0]);
    if (!cache.has(key)) {
      const ranked = scoreMusicCandidates(tracks, [...keywords, ...customKeywords],
        { dshLabels: labels, emotionFirst: true, customKeywords });
      const oldIds = new Set(prior.map(row => row?.id));
      const oldNames = new Set(prior.filter(row => typeof row?.title === 'string').map(row => dshTitle(row.title)));
      const seen = new Set(), fresh = [], old = [];
      for (const { id, title } of variedOrder(ranked, random)) {
        const name = dshTitle(title);
        if (seen.has(name)) continue;
        seen.add(name);
        (oldIds.has(id) || oldNames.has(name) ? old : fresh).push({ id, title });
      }
      cache.set(key, fresh.length >= DSH_MUSIC_TARGET ? fresh : [...fresh, ...old]);
    }
    return cache.get(key);
  };
}

// Spread the top slots among neighboring scenes before asking DSH. Ranking is
// a hint, so the final selection still needs an independent duplicate check.
export function prioritizeDshChoices(episodes) {
  const rows = episodes.flatMap(episode => (episode.segments || [episode]).map(unit =>
    ({ unit, number: episode.episodeNumber, picks: new Set(), cursor: 0 })));
  if (rows.length < 2) return;
  const reserved = new Map();
  // With enough music, avoid reuse beyond the mandatory five episodes as well.
  const distinct = rows.every(row => row.unit.candidates.length >= rows.length * DSH_MUSIC_TARGET);
  for (let round = 0; round < DSH_MUSIC_TARGET; round++) {
    for (const row of rows) {
      if (round >= (row.unit.remaining ?? DSH_MUSIC_TARGET)) continue;
      const pool = row.unit.candidates;
      while (row.cursor < pool.length) {
        const track = pool[row.cursor++];
        const name = dshTitle(track.title);
        const owners = reserved.get(name) || [];
        if (owners.some(n => distinct || Math.abs(n - row.number) < DSH_EPISODE_WINDOW)) continue;
        row.picks.add(track);
        reserved.set(name, [...owners, row.number]);
        break;
      }
    }
  }
  for (const { unit, picks } of rows) {
    unit.candidates = [...picks, ...unit.candidates.filter(track => !picks.has(track))];
  }
}
