import { episodeNumber } from './batch-analysis.mjs';

export const MAX_VERIFICATION_EPISODES = 500;
const videoExtension = /\.(?:mp4|mov|m4v|mkv|webm|avi|wmv|m2ts|mts|ts)$/i;
const separators = /^[\s_.·—–-]+|[\s_.·—–-]+$/g;
const episodeDigits = '0-9零〇一二两三四五六七八九十百千';
const chineseEpisode = new RegExp(`第\\s*([${episodeDigits}]+)\\s*[集话回]`, 'g');
const leadingEpisode = new RegExp(`^([${episodeDigits}]+)\\s*[集话回](?![0-9])`);
const episodeSpan = new RegExp(`(?:第\\s*)?[${episodeDigits}]+\\s*[集话回]?\\s*[-—–~至]\\s*(?:第\\s*)?[${episodeDigits}]+\\s*[集话回]`);
const englishEpisode = /(?:^|[\s_.()[\]·—–-])ep(?:isode)?[\s_.-]*(\d+)(?![a-z0-9])/gi;
const cleanMarker = /无字幕(?:版|成片)?|无字版|无字$|(?:^|[\s_.()[\]·—–-])(?:no[\s_.-]*sub(?:title)?s?|clean)(?=$|[\s_.()[\]·—–-])/i;
const mainMarker = /有字幕(?:版)?|带字幕(?:版)?|成片/;
const copySuffix = /(?:\s*\(\d+\))+$/;
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

export function verificationRange(from, to) {
  const start = Number(from), end = Number(to);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > 9999 || end < start) {
    throw new Error('请输入有效的起始集和结束集（1–9999）。');
  }
  if (end - start + 1 > MAX_VERIFICATION_EPISODES) throw new Error('每次最多验收 500 集，请分批检查。');
  return { start, end };
}

function readEpisode(stem) {
  if (episodeSpan.test(stem)) return null;
  const matches = [...stem.matchAll(chineseEpisode), ...stem.matchAll(englishEpisode)];
  const leading = stem.match(leadingEpisode);
  if (leading) matches.push(leading);
  const numbers = [...new Set(matches.map(match => episodeNumber(match[1])))];
  if (numbers.length) return numbers.length === 1 && numbers[0] > 0 ? numbers[0] : null;
  const trimmed = stem.replace(cleanMarker, '').replace(mainMarker, '').replace(separators, '');
  return /^\d+$/.test(trimmed) && +trimmed > 0 ? Number(trimmed) : null;
}

export function planExportVerification(files, { project, first, last, dual }) {
  const { start, end } = verificationRange(first, last);
  const projectName = normalize(project);
  const rows = Array.from({ length: end - start + 1 }, (_, index) => ({
    episode: start + index, main: [], ...(dual ? { clean: [] } : {}),
  }));
  const unassigned = [];
  for (const file of files) {
    if (!videoExtension.test(file.name)) continue;
    const path = file.webkitRelativePath || file.name;
    const parts = path.split('/').map(normalize);
    const name = parts.pop();
    const stem = name.replace(videoExtension, '').replace(copySuffix, '');
    if (projectName && ![stem, ...parts].some(part => part.includes(projectName))) continue;
    const title = projectName && stem.startsWith(projectName) ? stem.slice(projectName.length).replace(separators, '') : stem;
    const episode = readEpisode(title)
      ?? parts.slice().reverse().filter(folder => /^(?:第[\d零〇一二两三四五六七八九十百千]|ep(?:isode)?[\s_.-]*\d)/i.test(folder)).map(readEpisode).find(Boolean);
    const clean = cleanMarker.test(title) || (!mainMarker.test(title) && parts.some(folder => cleanMarker.test(folder)));
    if (!episode) { unassigned.push(path); continue; }
    if (episode < start || episode > end || clean && !dual) continue;
    rows[episode - start][clean ? 'clean' : 'main'].push({ path, file });
  }
  return { rows, unassigned };
}
