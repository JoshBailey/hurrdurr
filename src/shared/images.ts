/**
 * Transcript images are content addressed. Pi stores screenshots and attachments inline as
 * base64, which made a large session's JSON payload 80% image data and re-sent it on every
 * refresh, so the server projects each block to an ID and serves the bytes separately.
 *
 * The ID is the base64url-encoded SHA-256 digest of the decoded bytes, which lets the client
 * cache a response forever: different bytes can never share an ID.
 */
export const TRANSCRIPT_IMAGE_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function transcriptImageUrl(imageId: string): string {
  return `/api/images/${imageId}`;
}
