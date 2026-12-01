export const WEB_MUSIC_WINDOW_SIZE = 60;
export const WEB_MUSIC_WINDOW_CYCLE = 5;

export function webMusicWindowCount(tracks) {
  return Math.max(1, Math.ceil(tracks.length / WEB_MUSIC_WINDOW_SIZE));
}

// Keep each episode's starting slot, then walk the full library once.
export function webMusicWindow(tracks, episodeNumber = 1, offset = 0) {
  const windows = webMusicWindowCount(tracks);
  const episode = Number.isSafeInteger(episodeNumber) && episodeNumber > 0 ? episodeNumber : 1;
  const slot = (((episode - 1) % WEB_MUSIC_WINDOW_CYCLE) + offset) % windows;
  const start = slot * WEB_MUSIC_WINDOW_SIZE;
  return { slot, start, end: Math.min(start + WEB_MUSIC_WINDOW_SIZE, tracks.length), tracks: tracks.slice(start, start + WEB_MUSIC_WINDOW_SIZE) };
}
