export function stopMediaStreamTracks(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return 0;
  const tracks = stream.getTracks();
  for (const track of tracks) {
    try { track.stop(); } catch { /* Continue stopping remaining tracks. */ }
  }
  return tracks.length;
}
