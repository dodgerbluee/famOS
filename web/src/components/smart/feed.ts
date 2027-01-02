/** Asks Home Assistant to start the video, so it is further along when someone opens the camera. */
export function warmUpVideo(marker: string) {
  void fetch(feedAddress(marker) + '&hls=playlist.m3u8', { credentials: 'include' }).catch(() => {});
}

export function feedAddress(marker: string) {
  return (import.meta.env.VITE_API_URL || '') + '/api/smart/camera?marker=' + encodeURIComponent(marker);
}
