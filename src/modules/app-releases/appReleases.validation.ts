import { z } from 'zod';
import { RELEASE_APPS } from './appRelease.model';

export const MAX_APK_BYTES = 250 * 1024 * 1024;
// The admin sends the file in pieces this big, so no single request runs into
// the web server's body-size or time limits.
export const PART_BYTES = 4 * 1024 * 1024;

const app = z.enum(RELEASE_APPS);

export const listReleasesSchema = z.object({ app });

export const startUploadSchema = z.object({
  app,
  sizeBytes: z.number().int().min(1024, 'This file is empty').max(MAX_APK_BYTES, `The APK can be up to ${MAX_APK_BYTES / 1024 / 1024} MB`),
});

export const uploadPartSchema = z.object({ offset: z.coerce.number().int().min(0).max(MAX_APK_BYTES) });

export const updateReleaseSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
  mandatory: z.boolean().optional(),
});

export const publishReleaseSchema = z.object({
  // The office confirmed that this build is signed with a different key, so
  // people must remove the old app before they can install it.
  acceptNewKey: z.boolean().default(false),
});

export const latestReleaseSchema = z.object({
  app,
  versionCode: z.coerce.number().int().min(0).max(2147483647).default(0),
  sdk: z.coerce.number().int().min(1).max(1000).optional(),
});
