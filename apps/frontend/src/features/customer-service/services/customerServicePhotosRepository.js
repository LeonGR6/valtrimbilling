import { requireSupabase } from '../../../services/api.js'

const BUCKET = 'customer-service-photos'
const LINK_SECONDS = 3600

// The photos that came in the customer's email, as the reduced WebP copies the server
// stores (decided 25 Nov 2026), with short-lived signed links. Only ADMIN and CUSTOMER_SERVICE
// can read them: the table and the bucket both check the role. missing counts the photos that
// could not be copied, and waiting the ones still to be copied (finding 14).
export async function listRequestPhotos(requestId) {
  const client = await requireSupabase()
  const { data: rows, error } = await client.from('service_request_photos')
    .select('id, status, original_filename, width, height, size_bytes, object_path')
    .eq('request_id', requestId)
    .order('id')
  if (error) throw new Error('The photos from the email could not be loaded.', { cause: error })
  const data = rows.filter((photo) => photo.status === 'STORED')
  const missing = rows.filter((photo) => photo.status === 'FAILED').length
  const waiting = rows.filter((photo) => photo.status === 'PENDING').length
  if (!data.length) return { photos: [], missing, waiting }
  const { data: links, error: linkError } = await client.storage.from(BUCKET)
    .createSignedUrls(data.map((photo) => photo.object_path), LINK_SECONDS)
  if (linkError) throw new Error('The photos from the email could not be opened.', { cause: linkError })
  const urlByPath = new Map(links.filter((link) => !link.error && link.signedUrl).map((link) => [link.path, link.signedUrl]))
  const photos = data.filter((photo) => urlByPath.has(photo.object_path)).map((photo) => ({
    id: photo.id,
    name: photo.original_filename,
    width: photo.width,
    height: photo.height,
    sizeBytes: photo.size_bytes,
    url: urlByPath.get(photo.object_path),
  }))
  return { photos, missing: missing + data.length - photos.length, waiting }
}
