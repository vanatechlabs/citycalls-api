import fs from 'fs';
import path from 'path';
import { initializeApp, cert, deleteApp, App } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { env } from '../config/env';

// Same adapter-selection pattern as emailAdapter.ts/whatsappAdapter.ts
// (docs/14-integration-architecture.md §1) — this module only concerns
// itself with "how to actually send"; notifications.ts decides whether to
// call it at all (SKIPPED_INTEGRATION_DISABLED when isPushEnabled() is false).
// firebase-admin v12+ dropped the old `admin.credential`/`admin.app.App`
// namespace API in favor of these per-module imports.
//
// Where the Firebase service-account key comes from, first match wins:
//   1. FIREBASE_SERVICE_ACCOUNT_JSON (the file's text) in the env
//   2. FIREBASE_SERVICE_ACCOUNT_PATH (a path to the file) in the env
//   3. any key .json dropped in backend/secrets/ (no env needed; git-ignored)
//   4. the key a Super Admin uploaded in Admin → Notifications (stored
//      encrypted in MongoDB; firebaseKey.service.ts loads it here)
// FIREBASE_ENABLED=false switches 1–3 off; nothing else is needed in the env.
export type PushKeySource = 'ENV' | 'FILE' | 'ADMIN';
export type EnvKeyState = 'READY' | 'NO_KEY' | 'TURNED_OFF' | 'BAD_JSON' | 'WRONG_PROJECT';

/** backend/secrets (from src/lib or dist/lib). */
export const SECRETS_DIR = path.resolve(__dirname, '../../secrets');

let adminKey: { json: string; keyId: string } | null = null;
let app: App | undefined;
let appKeyId: string | undefined;

interface ServerKey { state: EnvKeyState; from?: 'ENV_JSON' | 'ENV_PATH' | 'SECRETS_FILE'; file?: string; json?: string }
let serverKey: ServerKey | undefined;

function checkKey(text: string): EnvKeyState {
  try {
    const sa = JSON.parse(text) as { type?: string; project_id?: string; private_key?: string };
    if (sa?.type !== 'service_account' || !sa.private_key) return 'BAD_JSON';
    return sa.project_id === env.firebase.projectId ? 'READY' : 'WRONG_PROJECT';
  } catch {
    return 'BAD_JSON';
  }
}

/** A key file in backend/secrets, as Firebase named it (…-firebase-adminsdk-….json) or renamed. */
function secretsFolderKey(): { file: string; json: string } | undefined {
  // Tests never pick up a developer's real key.
  if (env.nodeEnv === 'test') return undefined;
  let names: string[];
  try {
    names = fs.readdirSync(SECRETS_DIR).filter((n) => n.toLowerCase().endsWith('.json')).sort();
  } catch {
    return undefined;
  }
  for (const name of names) {
    try {
      const json = fs.readFileSync(path.join(SECRETS_DIR, name), 'utf8');
      if ((JSON.parse(json) as { type?: string })?.type === 'service_account') return { file: name, json };
    } catch {
      // Not a key file; try the next one.
    }
  }
  return undefined;
}

function resolveServerKey(): ServerKey {
  if (serverKey) return serverKey;
  const { serviceAccountJson, serviceAccountPath } = env.firebase;
  let found: Omit<ServerKey, 'state'> | undefined;
  if (serviceAccountJson) found = { from: 'ENV_JSON', json: serviceAccountJson };
  else if (serviceAccountPath) {
    try {
      found = { from: 'ENV_PATH', file: serviceAccountPath, json: fs.readFileSync(serviceAccountPath, 'utf8') };
    } catch {
      found = { from: 'ENV_PATH', file: serviceAccountPath, json: '' };
    }
  } else {
    const local = secretsFolderKey();
    if (local) found = { from: 'SECRETS_FILE', ...local };
  }
  if (!found) serverKey = { state: 'NO_KEY' };
  else if (!env.firebase.enabled) serverKey = { state: 'TURNED_OFF', from: found.from, file: found.file };
  else {
    const state = checkKey(found.json ?? '');
    if (state !== 'READY') console.error(`[push] Firebase key from ${found.from}${found.file ? ` (${found.file})` : ''} is not usable: ${state}`);
    serverKey = { state, ...found };
  }
  return serverKey;
}

/** Whether the server has its own usable key (env or backend/secrets), and if not, why. */
export function envKeyState(): EnvKeyState {
  return resolveServerKey().state;
}

/** Where the server's own key was found (never the key itself). */
export function serverKeyOrigin(): { from?: ServerKey['from']; file?: string } {
  const { from, file } = resolveServerKey();
  return { from, file: from === 'SECRETS_FILE' ? file : undefined };
}

/** Called by firebaseKey.service.ts whenever the uploaded key is loaded or changes. */
export function setUploadedFirebaseKey(key: { json: string; keyId: string } | null): void {
  adminKey = key;
}

export function pushKeySource(): PushKeySource | null {
  const server = resolveServerKey();
  if (server.state === 'READY') return server.from === 'SECRETS_FILE' ? 'FILE' : 'ENV';
  return adminKey ? 'ADMIN' : null;
}

function getApp(): App {
  const source = pushKeySource();
  if (!source) throw new Error('Firebase is not set up');
  const keyId = source === 'ADMIN' ? adminKey!.keyId : 'server';
  if (app && appKeyId === keyId) return app;
  // The key changed (uploaded or replaced): start a fresh Firebase app under
  // its own name and let the old one wind down.
  if (app) void deleteApp(app).catch(() => undefined);
  const json = source === 'ADMIN' ? adminKey!.json : resolveServerKey().json!;
  app = initializeApp({ credential: cert(JSON.parse(json)) }, `citycalls-push-${keyId}-${Date.now()}`);
  appKeyId = keyId;
  return app;
}

export function isPushEnabled(): boolean {
  return pushKeySource() !== null;
}

export interface SendPushInput {
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, string>;
  // Public https image shown in the expanded notification (admin broadcasts).
  imageUrl?: string;
}

export interface SendPushResult {
  successCount: number;
  failureCount: number;
  // Tokens FCM reported as invalid/unregistered — the caller (notifications.ts)
  // removes these from the recipient's stored token list so they aren't
  // retried forever on every future notification.
  invalidTokens: string[];
  // Distinct Firebase error codes for the failed tokens (e.g.
  // messaging/sender-id-mismatch), so a "why didn't it arrive" check can say why.
  errorCodes?: string[];
}

export async function sendPush(input: SendPushInput): Promise<SendPushResult> {
  if (input.tokens.length === 0) {
    return { successCount: 0, failureCount: 0, invalidTokens: [] };
  }

  // FCM takes at most 500 tokens per multicast call.
  const result: SendPushResult = { successCount: 0, failureCount: 0, invalidTokens: [] };
  for (let start = 0; start < input.tokens.length; start += 500) {
    const tokens = input.tokens.slice(start, start + 500);
    const response = await getMessaging(getApp()).sendEachForMulticast({
      tokens,
      notification: { title: input.title, body: input.body, ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}) },
      data: input.data,
      android: {
        priority: 'high',
        ...(input.imageUrl ? { notification: { imageUrl: input.imageUrl } } : {}),
      },
      ...(input.imageUrl ? { apns: { payload: { aps: { 'mutable-content': 1 } }, fcmOptions: { imageUrl: input.imageUrl } } } : {}),
    });
    result.successCount += response.successCount;
    result.failureCount += response.failureCount;
    response.responses.forEach((r: { success: boolean; error?: { code?: string } }, i: number) => {
      if (!r.success && r.error?.code && !result.errorCodes?.includes(r.error.code)) {
        result.errorCodes = [...(result.errorCodes ?? []), r.error.code];
      }
      if (!r.success && (r.error?.code === 'messaging/invalid-registration-token' || r.error?.code === 'messaging/registration-token-not-registered')) {
        result.invalidTokens.push(tokens[i]);
      }
    });
  }
  return result;
}
