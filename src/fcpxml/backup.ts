import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { atomicWrite, missing, withFileLock } from '../fs.js';
import type { XmlPath } from './io.js';
import { parseDocument } from './parser.js';

function backupDirs(target: XmlPath, home: string) {
  const key = createHash('sha256').update(target.inputPath).digest('hex').slice(0, 24);
  return [
    join(dirname(target.inputPath), '.fcp-ai-backups'),
    join(home, '.fcp-ai-kit', 'backups', key),
  ];
}

function backupPrefix(target: XmlPath): string {
  const name = basename(target.inputPath);
  if (Buffer.byteLength(name) <= 160) return `${name}.`;
  const key = createHash('sha256').update(name).digest('hex').slice(0, 16);
  return `${Array.from(name).slice(0, 32).join('')}.${key}.`;
}

function isBackupName(target: XmlPath, name: string): boolean {
  return name.startsWith(backupPrefix(target)) &&
    /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f-]{36}\.fcpxml$/.test(name.slice(backupPrefix(target).length));
}

export async function createBackup(target: XmlPath, home = homedir()): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${backupPrefix(target)}${timestamp}-${randomUUID()}.fcpxml`;
  const errors: unknown[] = [];
  for (const directory of backupDirs(target, home)) {
    const path = join(directory, name);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await copyFile(target.xmlPath, path, constants.COPYFILE_EXCL);
      return path;
    } catch (error) {
      errors.push(error);
    }
  }
  throw new Error(`Could not back up ${target.inputPath}: ${errors.map(String).join('; ')}`);
}

export async function listBackups(target: XmlPath, home = homedir()) {
  const backups: { id: string; path: string }[] = [];
  for (const directory of backupDirs(target, home)) {
    try {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isFile() && isBackupName(target, entry.name)) {
          backups.push({ id: entry.name, path: join(directory, entry.name) });
        }
      }
    } catch (error) {
      if (!missing(error) && !['EACCES', 'EPERM', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  return backups.sort((a, b) => b.id.localeCompare(a.id));
}

export async function restoreBackup(target: XmlPath, id: string, home = homedir()) {
  const match = (await listBackups(target, home)).find((backup) => backup.id === id);
  if (!match) throw new Error(`Backup not found for ${target.inputPath}`);

  return withFileLock(target.xmlPath, async () => {
    const xml = await readFile(match.path);
    parseDocument(xml.toString('utf8'));
    const original = await stat(target.xmlPath).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    const backupPath = original ? await createBackup(target, home) : undefined;
    await atomicWrite(target.xmlPath, xml);
    return { restoredFrom: match.path, outputPath: target.inputPath, backupPath };
  });
}
