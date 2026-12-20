export function buildEventPhotoUrl(
  apiPublicUrl: string,
  eventUuid: string,
  photoKey: string,
): string {
  const base = apiPublicUrl.replace(/\/+$/, "");
  return `${base}/api/v3/public/events/${eventUuid}/photo/${encodeURIComponent(photoKey)}`;
}
