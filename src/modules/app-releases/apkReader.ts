import { createHash, X509Certificate } from 'crypto';
import { open, FileHandle } from 'fs/promises';
import { promisify } from 'util';
import { inflateRaw } from 'zlib';

const inflate = promisify(inflateRaw);

// Reads what the office needs to know about an uploaded APK straight from the
// file: which app it is, its version, and who signed it. An APK is a zip whose
// AndroidManifest.xml is in Android's binary XML, with the signing block just
// before the zip's directory.

export interface ApkInfo {
  packageName: string;
  versionCode: number;
  versionName: string;
  minSdk?: number;
  /** Processor builds inside, e.g. arm64-v8a. */
  abis: string[];
  debuggable: boolean;
  /** SHA-256 of the signing certificate: updates must keep the same one. */
  certSha256: string;
  /** Signed with a computer's throw-away debug key. */
  debugCert: boolean;
}

export class ApkError extends Error {}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const MAX_MANIFEST = 4 * 1024 * 1024;
const MAX_DIRECTORY = 32 * 1024 * 1024;

async function readAt(file: FileHandle, offset: number, length: number) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  if (bytesRead !== length) throw new ApkError('The file is cut short. Upload it again.');
  return buffer;
}

interface ZipEntry { name: string; method: number; compressed: number; size: number; offset: number }

async function readDirectory(file: FileHandle, size: number) {
  const tailLength = Math.min(size, 65557);
  const tail = await readAt(file, size - tailLength, tailLength);
  let at = tail.length - 22;
  while (at >= 0 && tail.readUInt32LE(at) !== EOCD) at -= 1;
  if (at < 0) throw new ApkError('This is not an APK file.');
  const directorySize = tail.readUInt32LE(at + 12);
  const directoryOffset = tail.readUInt32LE(at + 16);
  if (directorySize > MAX_DIRECTORY || directoryOffset + directorySize > size) throw new ApkError('This APK is damaged. Build it again.');
  const directory = await readAt(file, directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  for (let p = 0; p + 46 <= directory.length && directory.readUInt32LE(p) === CENTRAL;) {
    const nameLength = directory.readUInt16LE(p + 28);
    entries.push({
      name: directory.toString('utf8', p + 46, p + 46 + nameLength),
      method: directory.readUInt16LE(p + 10),
      compressed: directory.readUInt32LE(p + 20),
      size: directory.readUInt32LE(p + 24),
      offset: directory.readUInt32LE(p + 42),
    });
    p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32);
  }
  return { entries, directoryOffset };
}

async function readEntry(file: FileHandle, entry: ZipEntry) {
  if (entry.size > MAX_MANIFEST || entry.compressed > MAX_MANIFEST) throw new ApkError('This APK is damaged. Build it again.');
  const local = await readAt(file, entry.offset, 30);
  const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  const data = await readAt(file, start, entry.compressed);
  return entry.method === 0 ? data : inflate(data, { maxOutputLength: MAX_MANIFEST });
}

// ─── Binary AndroidManifest.xml ──────────────────────────────────────────────

const ATTR = { versionCode: 0x0101021b, versionName: 0x0101021c, minSdk: 0x0101020c, debuggable: 0x0101000f };

function readStrings(xml: Buffer, at: number) {
  const count = xml.readUInt32LE(at + 8);
  const utf8 = (xml.readUInt32LE(at + 16) & 0x100) !== 0;
  const start = at + xml.readUInt32LE(at + 20);
  const offsets = at + xml.readUInt16LE(at + 2);
  return (index: number): string => {
    if (index < 0 || index >= count) return '';
    let p = start + xml.readUInt32LE(offsets + index * 4);
    if (utf8) {
      p += xml[p] & 0x80 ? 2 : 1; // length in characters
      let length = xml[p++];
      if (length & 0x80) length = ((length & 0x7f) << 8) | xml[p++];
      return xml.toString('utf8', p, p + length);
    }
    let length = xml.readUInt16LE(p);
    p += 2;
    if (length & 0x8000) { length = ((length & 0x7fff) << 16) | xml.readUInt16LE(p); p += 2; }
    return xml.toString('utf16le', p, p + length * 2);
  };
}

export function readManifest(xml: Buffer) {
  if (xml.length < 8 || xml.readUInt16LE(0) !== 0x0003) throw new ApkError('This APK is damaged. Build it again.');
  let text: (index: number) => string = () => '';
  let ids: number[] = [];
  const found: { packageName?: string; versionCode?: number; versionName?: string; minSdk?: number; debuggable: boolean } = { debuggable: false };
  for (let at = xml.readUInt16LE(2); at + 8 <= xml.length;) {
    const type = xml.readUInt16LE(at);
    const size = xml.readUInt32LE(at + 4);
    if (size < 8) break;
    if (type === 0x0001) text = readStrings(xml, at);
    else if (type === 0x0180) ids = Array.from({ length: (size - 8) / 4 }, (_, i) => xml.readUInt32LE(at + 8 + i * 4));
    else if (type === 0x0102) {
      const tag = text(xml.readInt32LE(at + 20));
      const first = at + 16 + xml.readUInt16LE(at + 24);
      const step = xml.readUInt16LE(at + 26);
      const count = xml.readUInt16LE(at + 28);
      for (let i = 0; i < count; i += 1) {
        const p = first + i * step;
        const nameIndex = xml.readInt32LE(p + 4);
        const id = ids[nameIndex];
        const raw = xml.readInt32LE(p + 8);
        const value = xml.readUInt32LE(p + 16);
        const string = () => text(raw >= 0 ? raw : value);
        if (tag === 'manifest' && text(nameIndex) === 'package') found.packageName = string();
        else if (tag === 'manifest' && id === ATTR.versionCode) found.versionCode = value;
        else if (tag === 'manifest' && id === ATTR.versionName) found.versionName = string();
        else if (tag === 'uses-sdk' && id === ATTR.minSdk) found.minSdk = value;
        else if (tag === 'application' && id === ATTR.debuggable) found.debuggable = value !== 0;
      }
    }
    at += size;
  }
  return found;
}

// ─── Signing certificate (APK Signature Scheme v2 / v3) ──────────────────────

async function readCertificate(file: FileHandle, directoryOffset: number) {
  if (directoryOffset < 32) return null;
  const footer = await readAt(file, directoryOffset - 24, 24);
  if (footer.toString('latin1', 8) !== 'APK Sig Block 42') return null;
  const size = Number(footer.readBigUInt64LE(0));
  if (size < 24 || size > MAX_DIRECTORY || size + 8 > directoryOffset) return null;
  const block = await readAt(file, directoryOffset - size, size - 24);
  for (let p = 0; p + 12 <= block.length;) {
    const length = Number(block.readBigUInt64LE(p));
    const id = block.readUInt32LE(p + 8);
    if (id === 0x7109871a || id === 0xf05368c0) {
      // signers → first signer → signed data → (digests) → certificates → first
      let q = p + 12 + 4 + 4 + 4;
      q += 4 + block.readUInt32LE(q);
      q += 4;
      const certLength = block.readUInt32LE(q);
      return block.subarray(q + 4, q + 4 + certLength);
    }
    p += 8 + length;
  }
  return null;
}

export async function readApk(path: string): Promise<ApkInfo> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size < 1024) throw new ApkError('This is not an APK file.');
    const { entries, directoryOffset } = await readDirectory(file, size);
    const manifest = entries.find((entry) => entry.name === 'AndroidManifest.xml');
    if (!manifest) throw new ApkError(entries.some((e) => e.name.endsWith('/AndroidManifest.xml'))
      ? 'This is an app bundle (.aab). Build an APK instead: flutter build apk --release' : 'This is not an APK file.');
    const info = readManifest(await readEntry(file, manifest));
    if (!info.packageName || !info.versionCode) throw new ApkError('Could not read the version from this APK.');
    const cert = await readCertificate(file, directoryOffset);
    if (!cert) throw new ApkError('This APK is not signed, so phones will refuse it. Build it again: flutter build apk --release');
    return {
      packageName: info.packageName,
      versionCode: info.versionCode,
      versionName: info.versionName ?? String(info.versionCode),
      minSdk: info.minSdk,
      abis: [...new Set(entries.flatMap((entry) => /^lib\/([^/]+)\/.+\.so$/.exec(entry.name)?.[1] ?? []))].sort(),
      debuggable: info.debuggable,
      certSha256: createHash('sha256').update(cert).digest('hex'),
      debugCert: /CN=Android Debug/i.test(new X509Certificate(cert).subject),
    };
  } catch (error) {
    if (error instanceof ApkError) throw error;
    // Out-of-range reads and bad zlib data both mean the same to the office.
    throw new ApkError('This APK is damaged. Build it again.');
  } finally {
    await file.close();
  }
}
