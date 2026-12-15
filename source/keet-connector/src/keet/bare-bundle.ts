import { open } from "node:fs/promises";

export interface BareBundleFileEntry {
  offset: number;
  length: number;
  mode?: number | undefined;
}

export interface BareBundleHeader {
  version?: unknown;
  id?: unknown;
  main?: string | undefined;
  imports?: Record<string, unknown> | undefined;
  resolutions?: Record<string, unknown> | undefined;
  addons?: Record<string, unknown> | unknown[] | undefined;
  assets?: Record<string, unknown> | unknown[] | undefined;
  files: Record<string, BareBundleFileEntry>;
}

export interface ParsedBareBundleHeader extends BareBundleHeader {
  headerLength: number;
  payloadOffset: number;
  file(name: string): BareBundleFileEntry | undefined;
  fileNames(): string[];
  hasFile(name: string): boolean;
}

export async function readBareBundleHeader(file: string): Promise<ParsedBareBundleHeader> {
  const handle = await open(file, "r");
  try {
    const { headerLength, payloadOffset } = await readHeaderLength(handle);
    const headerText = await readHeaderText(handle, headerLength);
    const header = parseHeader(headerText);
    return {
      ...header,
      headerLength,
      payloadOffset,
      file: (name: string) => header.files[name],
      fileNames: () => Object.keys(header.files),
      hasFile: (name: string) => header.files[name] !== undefined,
    };
  } finally {
    await handle.close();
  }
}

export async function readBareBundleFile(file: string, name: string): Promise<Buffer> {
  const header = await readBareBundleHeader(file);
  const entry = header.file(name);
  if (!entry) throw new Error(`Bare bundle file not found: ${name}`);

  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(entry.length);
    const { bytesRead } = await handle.read(buffer, 0, entry.length, header.payloadOffset + entry.offset);
    if (bytesRead !== entry.length) throw new Error(`Bare bundle file is truncated: ${name}`);
    return buffer;
  } finally {
    await handle.close();
  }
}

export async function readBareBundleText(file: string, name: string): Promise<string> {
  return (await readBareBundleFile(file, name)).toString("utf8");
}

export function resolveBareBundleFile(header: ParsedBareBundleHeader, specifier: string): string | undefined {
  const imported = stringRecordValue(header.imports, specifier);
  if (imported && header.hasFile(imported)) return imported;

  const resolved = stringRecordValue(header.resolutions, specifier);
  if (resolved && header.hasFile(resolved)) return resolved;

  if (header.hasFile(specifier)) return specifier;

  const suffix = specifier.startsWith("/") ? specifier.slice(1) : specifier;
  const matches = header.fileNames().filter((name) => name.endsWith(suffix));
  if (matches.length > 1) {
    throw new Error(`ambiguous Bare bundle file match for ${specifier}: ${matches.join(", ")}`);
  }
  return matches[0];
}

async function readHeaderLength(
  handle: Awaited<ReturnType<typeof open>>,
): Promise<{ headerLength: number; payloadOffset: number }> {
  const chunks: Buffer[] = [];
  const one = Buffer.alloc(1);
  let bytesReadTotal = 0;
  for (;;) {
    const { bytesRead } = await handle.read(one, 0, 1, null);
    if (bytesRead === 0) throw new Error("invalid Bare bundle header length");
    bytesReadTotal += bytesRead;
    if (one[0] === 0x0a) break;
    chunks.push(Buffer.from(one));
    if (chunks.length > 32) throw new Error("invalid Bare bundle header length");
  }

  const text = Buffer.concat(chunks).toString("utf8");
  const framedLength = Number(text);
  if (!Number.isInteger(framedLength) || framedLength <= 1) throw new Error("invalid Bare bundle header length");
  // The advertised frame length includes the newline already consumed above.
  const headerLength = framedLength - 1;
  return { headerLength, payloadOffset: bytesReadTotal + headerLength };
}

async function readHeaderText(handle: Awaited<ReturnType<typeof open>>, headerLength: number): Promise<string> {
  const buffer = Buffer.alloc(headerLength);
  const { bytesRead } = await handle.read(buffer, 0, headerLength, null);
  if (bytesRead !== headerLength) throw new Error("Bare bundle header is truncated");
  return buffer.toString("utf8");
}

function parseHeader(text: string): BareBundleHeader {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Bare bundle header must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Bare bundle header must be an object");
  }

  const item = parsed as Record<string, unknown>;
  const files = readFiles(item.files);
  return {
    version: item.version,
    id: item.id,
    main: optionalString(item.main, "Bare bundle header main"),
    imports: optionalObject(item.imports, "Bare bundle header imports"),
    resolutions: optionalObject(item.resolutions, "Bare bundle header resolutions"),
    addons: optionalBundleCollection(item.addons, "Bare bundle header addons"),
    assets: optionalBundleCollection(item.assets, "Bare bundle header assets"),
    files,
  };
}

function readFiles(value: unknown): Record<string, BareBundleFileEntry> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Bare bundle header must contain files");
  }
  const files = value as Record<string, unknown>;
  const entries = Object.entries(files);
  if (entries.length === 0) throw new Error("Bare bundle header must contain files");
  return Object.fromEntries(entries.map(([name, entry]) => [name, readFileEntry(entry, name)]));
}

function readFileEntry(value: unknown, name: string): BareBundleFileEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Bare bundle file entry must be an object: ${name}`);
  }
  const item = value as Record<string, unknown>;
  return {
    offset: nonNegativeInteger(item.offset, `Bare bundle file offset: ${name}`),
    length: nonNegativeInteger(item.length, `Bare bundle file length: ${name}`),
    mode: optionalNonNegativeInteger(item.mode, `Bare bundle file mode: ${name}`),
  };
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

function optionalObject(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function optionalBundleCollection(value: unknown, label: string): Record<string, unknown> | unknown[] | undefined {
  if (Array.isArray(value)) return value;
  return optionalObject(value, label);
}

function stringRecordValue(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function optionalNonNegativeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  return nonNegativeInteger(value, label);
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw new Error(`${label} must be a non-negative integer`);
  return value as number;
}
