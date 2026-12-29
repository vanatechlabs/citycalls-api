import express, { NextFunction, Request, Response, Router } from 'express';
import { pipeline } from 'stream/promises';
import { paramAsString, sendSuccess } from '../../lib/apiResponse';
import { logActivity } from '../../lib/auditLog';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { authMiddleware } from '../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../middleware/permission.middleware';
import { publicApiRateLimit } from '../../middleware/rateLimit.middleware';
import { validate } from '../../middleware/validate.middleware';
import { APP_PACKAGES, IAppRelease, ReleaseApp } from './appRelease.model';
import * as service from './appReleases.service';
import {
  latestReleaseSchema, listReleasesSchema, PART_BYTES, publishReleaseSchema, startUploadSchema, updateReleaseSchema, uploadPartSchema,
} from './appReleases.validation';

const router = Router();

type Handler = (req: ScopedRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as ScopedRequest, res).catch(next);
};
function adminOf(req: ScopedRequest) {
  if (!req.user) throw new UnauthorizedError();
  if (req.scope !== 'ALL') throw new ForbiddenError('Only head-office admins can do this');
  return req.user;
}

// ─── Phones ──────────────────────────────────────────────────────────────────

// Only the general limit here: many phones share one mobile network address,
// and every one of them asks this when the app opens.
router.get('/public/app-releases/latest', validate(latestReleaseSchema, 'query'), handle(async (req, res) => {
  const { app, versionCode, sdk } = req.query as unknown as { app: ReleaseApp; versionCode: number; sdk?: number };
  res.set('Cache-Control', 'no-store');
  sendSuccess(res, await service.getUpdateFor(app, versionCode, sdk), 'App update');
}));

async function sendApk(release: IAppRelease, req: Request, res: Response) {
  const size = release.sizeBytes;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    res.status(416).set('Content-Range', `bytes */${size}`).end();
    return;
  }
  res.status(range ? 206 : 200).set({
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': `attachment; filename="${release.app === 'CUSTOMER' ? 'CityCalls' : 'CityCalls-Field'}-${release.versionName.replace(/[^\w.-]/g, '_')}.apk"`,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    ETag: `"${release.sha256}"`,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  if (start === 0) void service.countDownload(release._id).catch(() => undefined);
  // The phone closing the app mid-download is normal, not a server error.
  await pipeline(service.openApk(release, start, end), res).catch((error) => { if (!res.headersSent) throw error; });
}

// A link the office can send for the first install.
router.get('/public/app-releases/:app/download', publicApiRateLimit, handle(async (req, res) => {
  const app = paramAsString(req.params.app).toUpperCase() as ReleaseApp;
  if (!(app in APP_PACKAGES)) { res.status(404).end(); return; }
  await sendApk(await service.getLatestDownload(app), req, res);
}));

router.get('/public/app-releases/:id/apk', publicApiRateLimit, handle(async (req, res) => {
  await sendApk(await service.getDownload(paramAsString(req.params.id)), req, res);
}));

// ─── Office ──────────────────────────────────────────────────────────────────
// What is published here gets installed on every phone, so it takes the same
// right as the system settings.

const canView = [authMiddleware, requirePermission('config', 'manageSettings')];

router.get('/app-releases', ...canView, validate(listReleasesSchema, 'query'), handle(async (req, res) => {
  adminOf(req);
  sendSuccess(res, await service.listReleases((req.query as unknown as { app: ReleaseApp }).app), 'App versions');
}));

router.post('/app-releases/uploads', ...canView, validate(startUploadSchema), handle(async (req, res) => {
  const user = adminOf(req);
  sendSuccess(res, { ...(await service.startUpload(req.body, user.sub)), partBytes: PART_BYTES }, 'Upload started', null, 201);
}));

router.put(
  '/app-releases/uploads/:uploadId/part',
  ...canView,
  validate(uploadPartSchema, 'query'),
  express.raw({ type: 'application/octet-stream', limit: PART_BYTES + 1024 }),
  handle(async (req, res) => {
    const user = adminOf(req);
    const { offset } = req.query as unknown as { offset: number };
    sendSuccess(res, await service.addPart(paramAsString(req.params.uploadId), offset, req.body as Buffer, user.sub), 'Part saved');
  }),
);

router.post('/app-releases/uploads/:uploadId/finish', ...canView, handle(async (req, res) => {
  const user = adminOf(req);
  const release = await service.finishUpload(paramAsString(req.params.uploadId), user.sub);
  await log(release, user, 'APP_RELEASE_UPLOADED');
  sendSuccess(res, release, 'APK uploaded', null, 201);
}));

router.delete('/app-releases/uploads/:uploadId', ...canView, handle(async (req, res) => {
  await service.cancelUpload(paramAsString(req.params.uploadId), adminOf(req).sub);
  sendSuccess(res, null, 'Upload cancelled');
}));

router.patch('/app-releases/:id', ...canView, validate(updateReleaseSchema), handle(async (req, res) => {
  const user = adminOf(req);
  const release = await service.updateRelease(paramAsString(req.params.id), req.body, user.sub);
  await log(release, user, 'APP_RELEASE_UPDATED');
  sendSuccess(res, release, 'Saved');
}));

router.post('/app-releases/:id/publish', ...canView, validate(publishReleaseSchema), handle(async (req, res) => {
  const user = adminOf(req);
  const release = await service.publishRelease(paramAsString(req.params.id), req.body, user.sub);
  await log(release, user, 'APP_RELEASE_PUBLISHED');
  sendSuccess(res, release, `Version ${release.versionName} is live`);
}));

router.post('/app-releases/:id/pause', ...canView, handle(async (req, res) => {
  const user = adminOf(req);
  const release = await service.pauseRelease(paramAsString(req.params.id), user.sub);
  await log(release, user, 'APP_RELEASE_PAUSED');
  sendSuccess(res, release, `Version ${release.versionName} is no longer offered`);
}));

router.delete('/app-releases/:id', ...canView, handle(async (req, res) => {
  const user = adminOf(req);
  const release = await service.deleteRelease(paramAsString(req.params.id));
  await log(release, user, 'APP_RELEASE_DELETED');
  sendSuccess(res, null, 'Version deleted');
}));

function log(release: IAppRelease, user: ReturnType<typeof adminOf>, action: string) {
  return logActivity({
    entityType: 'APP_RELEASE', entityId: String(release._id), user, action, module: 'config',
    newValue: { app: release.app, versionName: release.versionName, versionCode: release.versionCode, mandatory: release.mandatory, status: release.status },
  });
}

export default router;
