// Keeps image bytes in provider requests far below Anthropic's 32 MB body cap
// (HTTP 413 request_too_large, "Request exceeds the maximum size").
//
// Why: omp's images.autoResize only covers omp's own inputs (read, @file, paste,
// CLI args). Images returned by host/MCP tools, e.g. Paseo browser_screenshot
// (3200x2000 PNG at 2x DPR, 1.3-5.6 MB each), enter history at full size. About
// a dozen of them exceed the cap, and omp deliberately skips token compaction for
// a payload 413, so the session stays stuck until the images are removed.
//
// 1. tool_result: shrink oversized tool images with omp's autoResize policy (fit
//    1568x1568, smallest of PNG/JPEG/WebP, <= 500 KB) before they enter history.
// 2. context: if image data in one request still exceeds HIGH_WATER (history
//    recorded before this extension existed, or images from other sources), replace
//    the oldest images with a marker until under LOW_WATER. Drops are sticky per
//    session, so the prompt-cache prefix changes only when the budget trips.
//
// Extensions cannot read settings, so this runs regardless of images.autoResize.
// Delete this file to turn it off.

const MAX_EDGE = 1568 // omp images.autoResize box (Anthropic standard-tier long edge)
const MAX_BYTES = 512_000 // omp images.autoResize target, decoded bytes
const QUALITIES = [80, 70, 60, 50, 40]
const SCALES = [1, 0.75, 0.5, 0.35, 0.25]
const HIGH_WATER = 16 * 1024 * 1024 // base64 image chars per request; the cap also covers text
const LOW_WATER = 8 * 1024 * 1024
const OMITTED = '[image omitted: older image dropped to keep the request under the provider size limit]'
const WEBP_OK = !/^(1|true)$/i.test(process.env.OMP_NO_WEBP ?? '')

type ImageBlock = { type: 'image'; data: string; mimeType: string }
type Block = { type: string; [key: string]: unknown }
type Encoded = { bytes: Uint8Array; mimeType: string }

function isImage(block: unknown): block is ImageBlock {
  return (block as Block | null)?.type === 'image' && typeof (block as ImageBlock).data === 'string'
}

async function encodeSmallest(src: Uint8Array, width: number, height: number, quality: number, withPng: boolean): Promise<Encoded> {
  const jobs: Promise<Encoded>[] = [
    new Bun.Image(src).resize(width, height).jpeg({ quality }).bytes().then((bytes) => ({ bytes, mimeType: 'image/jpeg' })),
  ]
  if (WEBP_OK) jobs.push(new Bun.Image(src).resize(width, height).webp({ quality }).bytes().then((bytes) => ({ bytes, mimeType: 'image/webp' })))
  if (withPng) jobs.push(new Bun.Image(src).resize(width, height).png().bytes().then((bytes) => ({ bytes, mimeType: 'image/png' })))
  const results = await Promise.all(jobs)
  return results.reduce((best, next) => (next.bytes.length < best.bytes.length ? next : best))
}

async function shrink(image: ImageBlock): Promise<{ image: ImageBlock; note?: string } | undefined> {
  const src = Buffer.from(image.data, 'base64')
  let width: number
  let height: number
  try {
    ;({ width, height } = await new Bun.Image(src).metadata())
  } catch {
    return undefined // undecodable: keep as-is; the context budget still bounds it
  }
  if (width <= MAX_EDGE && height <= MAX_EDGE && src.length <= MAX_BYTES) return undefined
  const fit = Math.min(1, MAX_EDGE / width, MAX_EDGE / height)
  let best: Encoded | undefined
  let w = width
  let h = height
  search: for (const scale of SCALES) {
    const sw = Math.round(width * fit * scale)
    const sh = Math.round(height * fit * scale)
    if (best && (sw < 100 || sh < 100)) break
    w = Math.max(1, sw)
    h = Math.max(1, sh)
    for (const quality of QUALITIES) {
      best = await encodeSmallest(src, w, h, quality, best === undefined)
      if (best.bytes.length <= MAX_BYTES) break search
    }
  }
  if (!best || best.bytes.length >= src.length) return undefined
  const resized = { type: 'image' as const, data: Buffer.from(best.bytes).toString('base64'), mimeType: best.mimeType }
  if (w === width && h === height) return { image: resized }
  return {
    image: resized,
    note: `[Image: original ${width}x${height}, displayed at ${w}x${h}. Multiply coordinates by ${(width / w).toFixed(2)} to map to original image.]`,
  }
}

export default function imagePayloadGuard(pi): void {
  pi.on('tool_result', async (event) => {
    const content: Block[] | undefined = event.content
    if (!Array.isArray(content) || !content.some(isImage)) return undefined
    const next: Block[] = []
    let changed = false
    for (const block of content) {
      const shrunk = isImage(block) ? await shrink(block) : undefined
      if (!shrunk) {
        next.push(block)
        continue
      }
      next.push(shrunk.image)
      if (shrunk.note) next.push({ type: 'text', text: shrunk.note })
      changed = true
    }
    return changed ? { content: next } : undefined
  })

  const dropped = new Set<number | bigint>()
  pi.on('context', (event) => {
    const hits: { message: number; block: number; key: number | bigint }[] = []
    const sizes = new Map<number | bigint, number>() // unique images, insertion order = oldest first
    event.messages.forEach((message: { content?: unknown }, m: number) => {
      if (!Array.isArray(message?.content)) return
      message.content.forEach((block: unknown, b: number) => {
        if (!isImage(block)) return
        const key = Bun.hash(block.data)
        hits.push({ message: m, block: b, key })
        sizes.set(key, (sizes.get(key) ?? 0) + block.data.length)
      })
    })
    let kept = 0
    for (const [key, size] of sizes) if (!dropped.has(key)) kept += size
    if (kept > HIGH_WATER) {
      for (const [key, size] of sizes) {
        if (kept <= LOW_WATER) break
        if (dropped.has(key)) continue
        dropped.add(key)
        kept -= size
      }
    }
    let changed = false
    for (const hit of hits) {
      if (!dropped.has(hit.key)) continue
      event.messages[hit.message].content[hit.block] = { type: 'text', text: OMITTED }
      changed = true
    }
    return changed ? { messages: event.messages } : undefined
  })
}
