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
// The key comes from the server env (FIREBASE_ENABLED + FIREBASE_SERVICE_
// ACCOUNT_JSON/PATH) or, when that isn't set, from the key a Super Admin
// uploaded in Admin → Notifications (firebaseKey.service.ts loads it here).
export type PushKeySource = 'ENV' | 'ADMIN';

let adminKey: { json: string; keyId: string } | null = null;
let app: App | undefined;
let appKeyId: string | undefined;

function envKeyReady(): boolean {
  return env.firebase.enabled && !!(env.firebase.serviceAccountJson || env.firebase.serviceAccountPath);
}

/** Called by firebaseKey.service.ts whenever the uploaded key is loaded or changes. */
export function setUploadedFirebaseKey(key: { json: string; keyId: string } | null): void {
  adminKey = key;
}

export function pushKeySource(): PushKeySource | null {
  if (envKeyReady()) return 'ENV';
  return adminKey ? 'ADMIN' : null;
}

function getApp(): App {
  const source = pushKeySource();
  if (!source) throw new Error('Firebase is not set up');
  const keyId = source === 'ENV' ? 'env' : adminKey!.keyId;
  if (app && appKeyId === keyId) return app;
  // The key changed (uploaded or replaced): start a fresh Firebase app under
  // its own name and let the old one wind down.
  if (app) void deleteApp(app).catch(() => undefined);
  const credential = source === 'ENV'
    ? env.firebase.serviceAccountJson
      ? cert(JSON.parse(env.firebase.serviceAccountJson))
      : cert(env.firebase.serviceAccountPath as string)
    : cert(JSON.parse(adminKey!.json));
  app = initializeApp({ credential }, `citycalls-push-${keyId}-${Date.now()}`);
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
      if (!r.success && (r.error?.code === 'messaging/invalid-registration-token' || r.error?.code === 'messaging/registration-token-not-registered')) {
        result.invalidTokens.push(tokens[i]);
      }
    });
  }
  return result;
}
