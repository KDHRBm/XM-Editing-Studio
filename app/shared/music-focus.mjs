export function musicFocusRow(rows, target) {
  if (!target) return -1;
  const matchesJob = row => row.job.id === target.jobId;
  const index = rows.findIndex(row => matchesJob(row) && ((target.trackId && row.track?.id === target.trackId) || (target.audioUrl && row.track?.audioUrl === target.audioUrl)));
  return index < 0 ? rows.findIndex(matchesJob) : index;
}
