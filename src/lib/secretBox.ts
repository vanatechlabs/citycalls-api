import crypto from 'crypto';
import { env } from '../config/env';

// Encrypts secrets the admin pastes into the panel (e.g. the Firebase
// service-account key) before they go into MongoDB, so a database dump alone
// never exposes them. AES-256-GCM; the key comes from SECRETS_ENCRYPTION_KEY,
// or the JWT access secret when that isn't set. Changing that secret makes old
// saved values unreadable, and the admin uploads them again.
const VERSION = 'v1';
let cachedKey: Buffer | undefined;

function key(): Buffer {
  if (!cachedKey) {
    const root = env.secretsEncryptionKey;
    cachedKey = crypto.scryptSync(root, 'citycalls-secret-box', 32);
  }
  return cachedKey;
}

export function sealSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), data.toString('base64')].join(':');
}

/** The original text, or null when it can't be read (wrong key or damaged). */
export function openSecret(sealed: string): string | null {
  try {
    const [version, iv, tag, data] = sealed.split(':');
    if (version !== VERSION || !iv || !tag || !data) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
