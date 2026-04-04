/**
 * OPFS (Origin Private File System) persistence layer.
 *
 * Stores project files in the browser's sandboxed filesystem,
 * organized as: /vera-projects/<projectName>/<filename>
 */

async function getProjectDir(name: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  const projects = await root.getDirectoryHandle('vera-projects', { create: true })
  return projects.getDirectoryHandle(name, { create: true })
}

export async function saveProject(name: string, files: Map<string, string>): Promise<void> {
  const dir = await getProjectDir(name)

  // Write each file
  for (const [filename, content] of files) {
    const fileHandle = await dir.getFileHandle(filename, { create: true })
    const writable = await fileHandle.createWritable()
    await writable.write(content)
    await writable.close()
  }

  // Clean up files that no longer exist in the project
  const existingFiles = new Set(files.keys())
  for await (const [entryName] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    if (!existingFiles.has(entryName)) {
      await dir.removeEntry(entryName)
    }
  }
}

export async function loadProject(name: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  try {
    const root = await navigator.storage.getDirectory()
    const projects = await root.getDirectoryHandle('vera-projects')
    const dir = await projects.getDirectoryHandle(name)

    for await (const [entryName, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind === 'file') {
        const fileHandle = handle as FileSystemFileHandle
        const file = await fileHandle.getFile()
        const content = await file.text()
        files.set(entryName, content)
      }
    }
  } catch {
    // Project doesn't exist yet — return empty map
  }
  return files
}

export async function listProjects(): Promise<string[]> {
  const names: string[] = []
  try {
    const root = await navigator.storage.getDirectory()
    const projects = await root.getDirectoryHandle('vera-projects')
    for await (const [entryName, handle] of projects as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind === 'directory') {
        names.push(entryName)
      }
    }
  } catch {
    // No projects directory yet
  }
  return names
}

export async function deleteProject(name: string): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory()
    const projects = await root.getDirectoryHandle('vera-projects')
    await projects.removeEntry(name, { recursive: true })
  } catch {
    // Project doesn't exist — no-op
  }
}
