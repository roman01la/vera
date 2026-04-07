/**
 * OPFS-based storage for large assets (packs, WASM binaries).
 * Cache API can fail or be slow for large (>100MB) files.
 * OPFS provides per-origin persistent storage with no size limits.
 *
 * Files are stored under a flat namespace using a hash of the URL path.
 */

const OPFS_DIR = 'vera-assets'

function pathToKey(urlPath: string): string {
  // Strip leading slash and replace slashes with underscores
  return urlPath.replace(/^\//, '').replace(/\//g, '_')
}

async function getDir(): Promise<FileSystemDirectoryHandle | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const storage = (navigator as any).storage
  if (!storage?.getDirectory) return null
  try {
    const root = await storage.getDirectory()
    return await root.getDirectoryHandle(OPFS_DIR, { create: true })
  } catch {
    return null
  }
}

/** Check if a file exists in OPFS */
export async function opfsHas(urlPath: string): Promise<boolean> {
  const dir = await getDir()
  if (!dir) return false
  try {
    await dir.getFileHandle(pathToKey(urlPath))
    return true
  } catch {
    return false
  }
}

/** Write a file to OPFS from a Response stream */
export async function opfsWriteStream(
  urlPath: string,
  response: Response,
  onProgress?: (received: number) => void,
): Promise<void> {
  const dir = await getDir()
  if (!dir) throw new Error('OPFS not available')

  const handle = await dir.getFileHandle(pathToKey(urlPath), { create: true })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const writable = await (handle as any).createWritable()

  if (!response.body) {
    await writable.write(await response.arrayBuffer())
    await writable.close()
    return
  }

  const reader = response.body.getReader()
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    await writable.write(value)
    received += value.length
    onProgress?.(received)
  }
  await writable.close()
}

/** Read a file from OPFS as a Response */
export async function opfsRead(urlPath: string): Promise<Response | null> {
  const dir = await getDir()
  if (!dir) return null
  try {
    const handle = await dir.getFileHandle(pathToKey(urlPath))
    const file = await handle.getFile()
    const contentType = urlPath.endsWith('.wasm')
      ? 'application/wasm'
      : 'application/octet-stream'
    return new Response(file, {
      headers: { 'Content-Type': contentType },
    })
  } catch {
    return null
  }
}
