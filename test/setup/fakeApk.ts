import { deflateRawSync } from 'zlib';

// Builds a tiny file with just the parts of an APK the office reads: a zip
// with a binary AndroidManifest.xml and a v2 signing block. (The signature
// itself is not valid; checking it is Android's job.)

/** Self-signed test certificates: what a debug key and a release key look like. */
export const DEBUG_CERT = Buffer.from(
  'MIIBkzCCATmgAwIBAgIUXzWstgeTcltcBygLDSv/Ket+1mowCgYIKoZIzj0EAwIwNzEWMBQGA1UEAwwNQW5kcm9pZCBEZWJ1ZzEQMA4GA1UECgwHQW5kcm9pZDELMAkGA1UEBhMCVVMwIBcNMjYxMjI5MDYxMDA0WhgPMjEyNjEyMDUwNjEwMDRaMDcxFjAUBgNVBAMMDUFuZHJvaWQgRGVidWcxEDAOBgNVBAoMB0FuZHJvaWQxCzAJBgNVBAYTAlVTMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJ/6Fq199IDjHwZz466xEkshreLHnO0URnzEwqd6Bvjr8SG3+R5sJU4BGpinX9dlMQFWMMu5YjAjAKeqhU9AuZqMhMB8wHQYDVR0OBBYEFPmVSPc0xAfYUsmLS33nSQT/u/UzMAoGCCqGSM49BAMCA0gAMEUCIQCTqFr1tjY2U00kxW5UtIRXd2mU96jULbKqfuIAT1niwQIgUp9JYyAT1pbXFeTvQSxRbtTAcX9KsPI8Lfq88BKTLew=',
  'base64',
);
export const RELEASE_CERT = Buffer.from(
  'MIIBkzCCATmgAwIBAgIUc7p6A86dk7C3aLddmn+vz816nNIwCgYIKoZIzj0EAwIwNzEZMBcGA1UEAwwQVGVzdCBSZWxlYXNlIEtleTENMAsGA1UECgwEVGVzdDELMAkGA1UEBhMCVVMwIBcNMjYxMjI5MDYxMDA0WhgPMjEyNjEyMDUwNjEwMDRaMDcxGTAXBgNVBAMMEFRlc3QgUmVsZWFzZSBLZXkxDTALBgNVBAoMBFRlc3QxCzAJBgNVBAYTAlVTMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEvo3Z/cNvy3p+Au2Gjcr07NCpNzG+CW15CVABMUTRzdpCqmx89ei0Etv2gptRuzN2p6gff13HUCZjZ6BShOCc4aMhMB8wHQYDVR0OBBYEFELDC/401KD5sfiGPRbri8PV6N2OMAoGCCqGSM49BAMCA0gAMEUCIQCSlsUr1bYWWA6Ky3rSDnuadHqmMwo5J9rccq7jBR1khgIgTfZLwSzDeqd121fbUVdc4GSFhgHWTMcq0OKrWaVapPI=',
  'base64',
);

interface FakeApk { packageName: string; versionCode: number; versionName: string; debuggable?: boolean; minSdk?: number; cert?: Buffer | null; abi?: string; utf8?: boolean; paddingBytes?: number }

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const sized = (data: Buffer) => Buffer.concat([u32(data.length), data]);
const NONE = 0xffffffff;

function binaryManifest(o: FakeApk) {
  // Names with an Android resource id come first, as aapt writes them.
  const strings = ['versionCode', 'versionName', 'minSdkVersion', 'debuggable', 'package', 'manifest', 'uses-sdk', 'application', o.packageName, o.versionName];
  const encoded = strings.map((s) => (o.utf8
    ? Buffer.concat([Buffer.from([s.length, Buffer.byteLength(s)]), Buffer.from(s, 'utf8'), Buffer.from([0])])
    : Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)])));
  let position = 0;
  const offsets = encoded.map((e) => { const at = position; position += e.length; return u32(at); });
  const data = Buffer.concat([...encoded, Buffer.alloc((4 - (position % 4)) % 4)]);
  const stringsStart = 28 + offsets.length * 4;
  const pool = Buffer.concat([u16(0x0001), u16(28), u32(stringsStart + data.length), u32(strings.length), u32(0), u32(o.utf8 ? 0x100 : 0), u32(stringsStart), u32(0), ...offsets, data]);
  const ids = [0x0101021b, 0x0101021c, 0x0101020c, 0x0101000f];
  const map = Buffer.concat([u16(0x0180), u16(8), u32(8 + ids.length * 4), ...ids.map(u32)]);
  const attribute = (name: number, raw: number, type: number, value: number) => Buffer.concat([u32(NONE), u32(name), u32(raw), u16(8), Buffer.from([0, type]), u32(value)]);
  const element = (name: number, attributes: Buffer[]) => Buffer.concat([
    u16(0x0102), u16(16), u32(36 + attributes.length * 20), u32(1), u32(NONE), u32(NONE), u32(name), u16(20), u16(20), u16(attributes.length), u16(0), u16(0), u16(0), ...attributes,
  ]);
  const body = Buffer.concat([
    pool, map,
    element(5, [attribute(0, NONE, 0x10, o.versionCode), attribute(1, 9, 0x03, 9), attribute(4, 8, 0x03, 8)]),
    element(6, [attribute(2, NONE, 0x10, o.minSdk ?? 24)]),
    element(7, o.debuggable ? [attribute(3, NONE, 0x12, NONE)] : []),
  ]);
  return Buffer.concat([u16(0x0003), u16(8), u32(8 + body.length), body]);
}

export function fakeApk(options: FakeApk): Buffer {
  const files = [
    { name: 'AndroidManifest.xml', data: binaryManifest(options), deflate: true },
    { name: `lib/${options.abi ?? 'arm64-v8a'}/libapp.so`, data: Buffer.alloc(options.paddingBytes ?? 2048, 7), deflate: false },
  ];
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const stored = file.deflate ? deflateRawSync(file.data) : file.data;
    const name = Buffer.from(file.name);
    const common = [u16(0), u16(file.deflate ? 8 : 0), u32(0), u32(0), u32(stored.length), u32(file.data.length), u16(name.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), u16(20), ...common, name, stored]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), ...common, u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    locals.push(local);
    offset += local.length;
  }
  const signing: Buffer[] = [];
  if (options.cert !== null) {
    const signedData = Buffer.concat([sized(sized(Buffer.alloc(8))), sized(sized(options.cert ?? RELEASE_CERT)), sized(Buffer.alloc(0))]);
    const signers = sized(sized(sized(signedData)));
    const pair = Buffer.concat([u64(signers.length + 4), u32(0x7109871a), signers]);
    const size = pair.length + 24;
    signing.push(u64(size), pair, u64(size), Buffer.from('APK Sig Block 42'));
  }
  const directory = Buffer.concat(central);
  const directoryAt = offset + signing.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(directory.length), u32(directoryAt), u16(0)]);
  return Buffer.concat([...locals, ...signing, directory, end]);
}
