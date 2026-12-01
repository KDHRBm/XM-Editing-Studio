// Catalog arrays are replaced on refresh. Share an index across the library,
// segment cards and history without retaining obsolete catalogs indefinitely.
const indexes = new WeakMap();
export function musicTrackIndex(tracks) {
  let index = indexes.get(tracks);
  if (!index) { index = new Map(tracks.map(track => [track.id, track])); indexes.set(tracks, index); }
  return index;
}
