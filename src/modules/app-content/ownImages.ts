import type { Request } from 'express';
import { env } from '../../config/env';
import { ValidationError } from '../../lib/errors';
import { FileModel } from '../files/files.model';

// Pictures customers download may only come from our own uploads, so nobody can
// point thousands of phones at a stranger's server.

/** Uploads made to be shown to everyone; never a customer's photo or a partner's document. */
const PUBLIC_PICTURES = /^(APP_|WEBSITE_|NAVBAR_|CATALOG_IMAGE|MARKETING_MEDIA)/;

/** The names this API is reached by, for full addresses of pictures it stores itself. */
export function hostsOf(req: Request): string[] {
  return [req.get('host'), req.get('x-forwarded-host')].filter((host): host is string => Boolean(host)).map((host) => host.toLowerCase());
}

async function isOwnImage(value: string, hosts: string[]): Promise<boolean> {
  const cloud = env.cloudinary.cloudName;
  let stored = value;
  if (!value.startsWith('/')) {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    if (cloud && value.startsWith(`https://res.cloudinary.com/${cloud}/image/upload/`)) return true;
    if (hosts.includes(url.host.toLowerCase()) && /^https?:$/.test(url.protocol)) stored = url.pathname;
  }
  // An address on another host only passes when it is the exact one an upload was registered with.
  return Boolean(await FileModel.exists({ url: stored, category: PUBLIC_PICTURES, mimeType: /^image\//, deletedAt: { $exists: false } }));
}

/** `kept` are addresses already saved on the record: they were fine before and stay fine. */
export async function assertOwnImages(images: { field: string; value?: string | null }[], hosts: string[], kept: (string | null | undefined)[] = []): Promise<void> {
  for (const { field, value } of images) {
    if (!value || kept.includes(value) || (await isOwnImage(value, hosts))) continue;
    throw new ValidationError([{ field, code: 'NOT_OUR_IMAGE', message: 'Upload the picture here. Links to other websites are not allowed.' }]);
  }
}
