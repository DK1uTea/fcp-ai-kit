import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { atomicWrite, fileExists, missing, withFileLock } from '../fs.js';
import { createBackup } from './backup.js';
import { parseDocument, serializeDocument } from './parser.js';
import type { Document } from './parser.js';
import { validateDocument } from './validator.js';
import { rebaseMediaSources } from '../media/silence.js';

export interface XmlPath {
  inputPath: string;
  xmlPath: string;
}

export async function resolveXmlPath(path: string, allowMissing = false): Promise<XmlPath> {
  let inputPath = resolve(path);
  const extension = extname(inputPath).toLowerCase();
  if (!['.fcpxml', '.fcpxmld'].includes(extension)) throw new Error('Expected a .fcpxml file or .fcpxmld bundle');
  try {
    inputPath = await realpath(inputPath);
  } catch (error) {
    if (!allowMissing || !missing(error)) throw error;
    inputPath = join(await realpath(dirname(inputPath)), basename(inputPath));
    if (extension === '.fcpxmld') throw new Error('Output bundles must already exist. Use a .fcpxml output path to create a new file.');
    return { inputPath, xmlPath: inputPath };
  }
  const xmlPath = extension === '.fcpxmld' ? join(inputPath, 'Info.fcpxml') : inputPath;
  const info = await stat(xmlPath).catch((error: unknown) => {
    if (allowMissing && missing(error)) return undefined;
    throw error;
  });
  if (info && !info.isFile()) throw new Error(`Expected a regular FCPXML file: ${xmlPath}`);
  return { inputPath, xmlPath };
}

export async function readXml(path: string) {
  const location = await resolveXmlPath(path);
  const xml = await readFile(location.xmlPath, 'utf8');
  return { ...location, xml, document: parseDocument(xml) };
}

export interface EditOutput {
  inPlace?: boolean;
  outputPath?: string;
  suffix?: string;
}

export async function writeEdit(source: XmlPath & { xml: string }, document: Document, options: EditOutput = {}) {
  if (options.inPlace && options.outputPath) throw new Error('Choose either inPlace or outputPath');
  const path = options.outputPath ??
    source.inputPath.replace(/\.fcpxmld?$/i, `.${options.suffix ?? 'edited'}.fcpxml`);
  const output = options.inPlace ? source : await resolveXmlPath(path, true);
  const canonical = process.platform === 'win32' || process.platform === 'darwin'
    ? (value: string) => value.toLowerCase() : (value: string) => value;
  if (!options.inPlace && canonical(output.xmlPath) === canonical(source.xmlPath)) {
    throw new Error('An in-place edit requires inPlace: true');
  }

  rebaseMediaSources(document, dirname(source.xmlPath), dirname(output.xmlPath));
  const xml = serializeDocument(document);
  const validation = validateDocument(parseDocument(xml));
  if (!validation.valid) throw new Error(`Edited FCPXML is invalid: ${validation.errors.join('; ')}`);

  return withFileLock(output.xmlPath, async () => {
    let backupPath: string | undefined;
    if (options.inPlace) {
      const current = await readFile(output.xmlPath, 'utf8');
      if (current !== source.xml) throw new Error('Source changed while editing. Inspect it again and retry.');
      backupPath = await createBackup(output);
    } else if (await fileExists(output.xmlPath)) {
      backupPath = await createBackup(output);
    }
    await atomicWrite(output.xmlPath, xml);
    return { outputPath: output.inputPath, backupPath, warnings: validation.warnings };
  });
}
