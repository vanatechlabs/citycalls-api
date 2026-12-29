import { createHash, randomUUID } from 'crypto';
import { createReadStream } from 'fs';
import { mkdir, open, readdir, rm, stat } from 'fs/promises';
import mongoose, { Types } from 'mongoose';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { AppError, ConflictError, NotFoundError } from '../../lib/errors';
import { ApkError, ApkInfo, readApk } from './apkReader';
import { APP_PACKAGES, AppReleaseModel, IAppRelease, ReleaseApp } from './appRelease.model';
import { MAX_APK_BYTES } from './appReleases.validation';

// How many APK files to keep per app; older ones that phones no longer get
// are removed so the database doesn't grow with every version.
const KEEP_FILES = 3;
const STALE_UPLOAD_MS = 24 * 3600000;
const UPLOAD_DIR = path.join(os.tmpdir(), 'citycalls-apk-uploads');

const badRequest = (code: string, message: string) => new AppError(422, message, [{ field: 'file', code, message }]);

function bucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'apks', chunkSizeBytes: 1024 * 1024 });
}

// ─── Upload in parts ─────────────────────────────────────────────────────────

interface PendingUpload { app: ReleaseApp; sizeBytes: number; userId: string; busy: boolean }
const pending = new Map<string, PendingUpload>();
const partPath = (id: string) => path.join(UPLOAD_DIR, `${id}.apk.part`);

async function clearStaleUploads() {
  for (const name of await readdir(UPLOAD_DIR).catch(() => [] as string[])) {
    const file = path.join(UPLOAD_DIR, name);
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > STALE_UPLOAD_MS) {
      pending.delete(name.replace('.apk.part', ''));
      await rm(file, { force: true });
    }
  }
}

export async function startUpload(input: { app: ReleaseApp; sizeBytes: number }, userId: string) {
  await mkdir(UPLOAD_DIR, { recursive: true });
  await clearStaleUploads();
  const uploadId = randomUUID();
  await (await open(partPath(uploadId), 'w')).close();
  pending.set(uploadId, { ...input, userId, busy: false });
  return { uploadId };
}

function pendingUpload(id: string, userId: string) {
  const upload = pending.get(id);
  // `pending` is keyed by ids made here, so a made-up id never reaches a path.
  if (!upload || upload.userId !== userId) throw new NotFoundError('This upload has ended. Choose the file again.');
  if (upload.busy) throw new ConflictError('The last part is still being saved', 'UPLOAD_BUSY');
  return upload;
}

export async function addPart(id: string, offset: number, data: Buffer, userId: string) {
  const upload = pendingUpload(id, userId);
  if (!Buffer.isBuffer(data) || data.length === 0) throw badRequest('EMPTY_PART', 'That part of the file was empty');
  upload.busy = true;
  try {
    const { size } = await stat(partPath(id));
    // The admin repeats a part when the connection dropped before our answer.
    if (offset + data.length <= size) return { received: size };
    if (offset !== size) throw new ConflictError('A part of the file is missing', 'PART_OUT_OF_ORDER');
    if (size + data.length > Math.min(upload.sizeBytes, MAX_APK_BYTES)) throw badRequest('FILE_TOO_LARGE', 'The file is bigger than expected');
    const file = await open(partPath(id), 'a');
    try { await file.writeFile(data); } finally { await file.close(); }
    return { received: size + data.length };
  } finally {
    upload.busy = false;
  }
}

export async function cancelUpload(id: string, userId: string) {
  pendingUpload(id, userId);
  pending.delete(id);
  await rm(partPath(id), { force: true });
}

function assertRightApk(info: ApkInfo, app: ReleaseApp) {
  if (info.packageName !== APP_PACKAGES[app]) {
    const other = (Object.keys(APP_PACKAGES) as ReleaseApp[]).find((key) => APP_PACKAGES[key] === info.packageName);
    throw badRequest('WRONG_APP', other
      ? `This is the ${other === 'CUSTOMER' ? 'customer' : 'vendor'} app. Upload it under ${other === 'CUSTOMER' ? 'Customer App' : 'Vendor App'}.`
      : `This APK is a different app (${info.packageName}).`);
  }
  if (info.abis.length && !info.abis.includes('arm64-v8a')) {
    throw badRequest('WRONG_ABI', 'This build does not run on current phones (arm64 is missing). Build it with: flutter build apk --release');
  }
}

export async function finishUpload(id: string, userId: string) {
  const upload = pendingUpload(id, userId);
  const file = partPath(id);
  upload.busy = true;
  try {
    const { size } = await stat(file);
    if (size !== upload.sizeBytes) throw new ConflictError('The file has not fully arrived yet', 'UPLOAD_INCOMPLETE');
    const info = await readApk(file).catch((error) => {
      throw error instanceof ApkError ? badRequest('BAD_APK', error.message) : error;
    });
    assertRightApk(info, upload.app);

    const hash = createHash('sha256');
    const stored = bucket().openUploadStream(`${upload.app.toLowerCase()}-${info.versionName}-${info.versionCode}.apk`);
    await pipeline(createReadStream(file), async function* tap(source) {
      for await (const chunk of source) { hash.update(chunk as Buffer); yield chunk; }
    }, stored);
    try {
      const release = await AppReleaseModel.create({
        app: upload.app,
        versionName: info.versionName,
        versionCode: info.versionCode,
        fileId: stored.id,
        sizeBytes: size,
        sha256: hash.digest('hex'),
        minSdk: info.minSdk,
        abis: info.abis,
        certSha256: info.certSha256,
        debugCert: info.debugCert,
        debuggable: info.debuggable,
        createdBy: userId,
        updatedBy: userId,
      });
      return release;
    } catch (error) {
      await removeFile(stored.id as Types.ObjectId);
      throw error;
    }
  } finally {
    // Wrong or damaged files are thrown away too; only "not fully arrived"
    // leaves the upload open so the rest can still be sent.
    const done = (await stat(file).catch(() => null))?.size === upload.sizeBytes;
    if (done) { pending.delete(id); await rm(file, { force: true }); } else upload.busy = false;
  }
}

// ─── Releases ────────────────────────────────────────────────────────────────

async function removeFile(fileId?: Types.ObjectId) {
  if (fileId) await bucket().delete(fileId).catch(() => undefined);
}

const newestLive = (app: ReleaseApp) => AppReleaseModel.findOne({ app, status: 'LIVE', fileId: { $exists: true } }).sort({ versionCode: -1, publishedAt: -1 });

export async function listReleases(app: ReleaseApp) {
  const [items, live] = await Promise.all([AppReleaseModel.find({ app }).sort({ createdAt: -1 }).limit(50).lean(), newestLive(app)]);
  return { items, liveId: live ? String(live._id) : null, packageName: APP_PACKAGES[app] };
}

async function findRelease(id: string) {
  const release = Types.ObjectId.isValid(id) ? await AppReleaseModel.findById(id) : null;
  if (!release) throw new NotFoundError('This version was not found');
  return release;
}

export async function updateRelease(id: string, input: { notes?: string; mandatory?: boolean }, userId: string) {
  const release = await findRelease(id);
  release.set({ ...input, updatedBy: userId });
  return release.save();
}

export async function publishRelease(id: string, options: { acceptNewKey: boolean }, userId: string) {
  const release = await findRelease(id);
  if (!release.fileId) throw new ConflictError('The file of this version was removed. Upload it again.', 'FILE_REMOVED');
  if (release.status === 'LIVE') return release;
  const highest = await AppReleaseModel.findOne({ app: release.app, _id: { $ne: release._id }, publishedAt: { $exists: true } }).sort({ versionCode: -1 });
  if (release.status === 'DRAFT' && highest && release.versionCode <= highest.versionCode) {
    throw new ConflictError(
      `Phones only update to a higher build number. This one is ${release.versionCode}, but ${highest.versionCode} was already published. Raise the number after the + in pubspec.yaml (for example ${highest.versionName}+${highest.versionCode + 1}) and build again.`,
      'VERSION_NOT_HIGHER',
    );
  }
  if (highest && highest.certSha256 !== release.certSha256 && !options.acceptNewKey) {
    throw new ConflictError('This APK is signed with a different key than the last version, so Android will not install it over the app people have now.', 'SIGNING_KEY_CHANGED');
  }
  release.set({ status: 'LIVE', publishedAt: release.publishedAt ?? new Date(), updatedBy: userId });
  await release.save();
  await pruneFiles(release.app);
  return release;
}

export async function pauseRelease(id: string, userId: string) {
  const release = await findRelease(id);
  if (release.status !== 'LIVE') throw new ConflictError('This version is not live', 'NOT_LIVE');
  release.set({ status: 'PAUSED', updatedBy: userId });
  return release.save();
}

export async function deleteRelease(id: string) {
  const release = await findRelease(id);
  if (release.status === 'LIVE') throw new ConflictError('Stop this version before deleting it', 'RELEASE_LIVE');
  // A published build number stays on record, so it can't be used twice.
  if (release.publishedAt) {
    await removeFile(release.fileId);
    release.set({ status: 'ARCHIVED', fileId: undefined });
    await release.save();
  } else {
    await release.deleteOne();
    await removeFile(release.fileId);
  }
  return release;
}

async function pruneFiles(app: ReleaseApp) {
  const withFiles = await AppReleaseModel.find({ app, fileId: { $exists: true }, publishedAt: { $exists: true } }).sort({ versionCode: -1 });
  for (const old of withFiles.slice(KEEP_FILES)) {
    await removeFile(old.fileId);
    // Its status stays, so a required version still counts for phones that
    // skipped it.
    old.set({ fileId: undefined });
    await old.save();
  }
}

// ─── What phones ask ─────────────────────────────────────────────────────────

/** The update for a phone on this build number, or null when it is up to date. */
export async function getUpdateFor(app: ReleaseApp, versionCode: number, sdk?: number) {
  const newer = await AppReleaseModel.find({ app, status: 'LIVE', versionCode: { $gt: versionCode } }).sort({ versionCode: -1 }).lean();
  const fits = newer.filter((release) => !sdk || !release.minSdk || release.minSdk <= sdk);
  const latest = fits.find((release) => release.fileId);
  if (!latest) return null;
  return {
    id: String(latest._id),
    versionName: latest.versionName,
    versionCode: latest.versionCode,
    notes: latest.notes,
    // Someone skipping versions must still take a required one in between.
    mandatory: fits.some((release) => release.mandatory),
    sizeBytes: latest.sizeBytes,
    sha256: latest.sha256,
    downloadPath: `/public/app-releases/${latest._id}/apk`,
  };
}

export async function getDownload(id: string): Promise<IAppRelease> {
  const release = await findRelease(id);
  if (release.status !== 'LIVE' || !release.fileId) throw new NotFoundError('This version is no longer available');
  return release;
}

export async function getLatestDownload(app: ReleaseApp) {
  const release = await newestLive(app);
  if (!release?.fileId) throw new NotFoundError('No version is available yet');
  return release;
}

/** Bytes start…end (inclusive) of a release's APK. */
export function openApk(release: IAppRelease, start: number, end: number) {
  return bucket().openDownloadStream(release.fileId!, { start, end: end + 1 });
}

export async function countDownload(id: unknown) {
  await AppReleaseModel.updateOne({ _id: id }, { $inc: { downloads: 1 } }, { timestamps: false });
}
