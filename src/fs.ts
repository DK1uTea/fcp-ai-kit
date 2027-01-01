import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';

export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export const MAC_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';

export async function findExecutable(name: string, searchPath?: string): Promise<string | undefined> {
  const path = searchPath ?? process.env.PATH ?? '';
  const fallback = searchPath === undefined && process.platform !== 'win32' ? MAC_PATH.split(':') : [];
  const dirs = new Set([...path.split(delimiter).filter(isAbsolute), ...fallback]);
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const directory of dirs) {
    for (const ext of extensions) {
      const candidate = join(directory, name + ext);
      if (await fileExists(candidate)) {
        try {
          await access(candidate, constants.X_OK);
          return candidate;
        } catch {
          continue;
        }
      }
    }
  }
  return undefined;
}

export async function atomicWrite(path: string, content: string | Buffer, defaultMode = 0o600): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  let mode = defaultMode;
  try {
    const existing = await lstat(path);
    if (!existing.isFile()) throw new Error(`Expected a regular file: ${path}`);
    mode = existing.mode & 0o777;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  try {
    await writeFile(temp, content, { flag: 'wx', mode });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function withFileLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const lock = `${path}.fcp-ai-kit.lock`;
  let handle;
  try {
    handle = await open(lock, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`File is locked: ${path}. Remove ${lock} only if no edit is running.`);
    }
    throw error;
  }
  try {
    return await work();
  } finally {
    await handle.close();
    await rm(lock, { force: true });
  }
}
