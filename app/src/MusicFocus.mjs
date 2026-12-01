let pending = null;
export const pendingMusicFocus = () => pending;
export function focusScriptMusic(job) {
  pending = { jobId: `script-${job.id}`, trackId: job.primary?.id || '', audioUrl: job.primary?.audioUrl || '', token: crypto.randomUUID() };
  window.dispatchEvent(new CustomEvent('xm-music-focus', { detail: pending }));
}
export function clearMusicFocus(token) { if (pending?.token === token) pending = null; }
