// A scan straight from the office scanner can weigh 30 MB for four checks. The AI and the storage take far less, and
// nothing is gained from more detail: a heavy file is drawn again, page by page, at a size that still reads well.

const SHRINK_OVER = 6 * 1024 * 1024
const LONG_SIDE = 2200
const QUALITY = 0.78

async function toJpeg(canvas) {
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', QUALITY) })
  if (!blob) throw new Error('The page could not be drawn.')
  return blob
}

function whiteCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width)
  canvas.height = Math.round(height)
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  return { canvas, context }
}

async function shrinkPdf(bytes) {
  const [{ pdfjs }, { PDFDocument }] = await Promise.all([import('react-pdf'), import('@cantoo/pdf-lib'), import('../../release-templates/components/pdfWorker.js')])
  // pdf.js keeps the bytes it is given, so it gets its own copy.
  const loading = pdfjs.getDocument({ data: bytes.slice() })
  try {
    const source = await loading.promise
    const target = await PDFDocument.create()
    for (let number = 1; number <= source.numPages; number += 1) {
      const page = await source.getPage(number)
      const natural = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(natural.width, natural.height) })
      const { canvas, context } = whiteCanvas(viewport.width, viewport.height)
      await page.render({ canvasContext: context, canvas, viewport }).promise
      const image = await target.embedJpg(await (await toJpeg(canvas)).arrayBuffer())
      target.addPage([natural.width, natural.height]).drawImage(image, { x: 0, y: 0, width: natural.width, height: natural.height })
      canvas.width = 0
      page.cleanup()
    }
    return await target.save()
  } finally {
    await loading.destroy()
  }
}

async function shrinkImage(bytes, mimeType) {
  const picture = await createImageBitmap(new Blob([bytes], { type: mimeType }))
  const scale = Math.min(1, LONG_SIDE / Math.max(picture.width, picture.height))
  const { canvas, context } = whiteCanvas(picture.width * scale, picture.height * scale)
  context.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  return new Uint8Array(await (await toJpeg(canvas)).arrayBuffer())
}

/** The same file, lighter when it was heavy. Answers { bytes, mimeType }. */
export async function shrinkFile(bytes, mimeType) {
  if (bytes.length <= SHRINK_OVER) return { bytes, mimeType }
  const isPdf = mimeType === 'application/pdf'
  try {
    const lighter = isPdf ? await shrinkPdf(bytes) : await shrinkImage(bytes, mimeType)
    if (lighter.length < bytes.length) return { bytes: lighter, mimeType: isPdf ? mimeType : 'image/jpeg' }
  } catch (error) {
    console.warn('A heavy file could not be made lighter.', error)
  }
  return { bytes, mimeType }
}
