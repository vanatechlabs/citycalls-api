import { cert, type ServiceAccount } from 'firebase-admin/app';
import { FirebaseKeyModel } from './firebaseKey.model';
import { openSecret, sealSecret } from '../../lib/secretBox';
import { envKeyState, pushKeySource, serverKeyOrigin, setUploadedFirebaseKey } from '../../lib/pushAdapter';
import { logActivity } from '../../lib/auditLog';
import { ValidationError } from '../../lib/errors';
import type { AccessTokenPayload } from '../../lib/jwt';
import { env } from '../../config/env';

// The Firebase key for phone pop-ups, uploaded by a Super Admin in Admin →
// Notifications instead of being put in the server env. The env key, when
// set, still wins (pushAdapter.pushKeySource).

// The Firebase project both apps are registered in (google-services.json
// "project_id"). A key from another project can't reach their phones.
export const EXPECTED_FIREBASE_PROJECT = env.firebase.projectId;

interface RawServiceAccount {
  type?: string;
  project_id?: string;
  client_email?: string;
  private_key?: string;
  private_key_id?: string;
  project_info?: unknown;
  client?: unknown;
}

// Asks Google for an access token with the key, which fails for a deleted or
// broken key. Kept on an object so tests can swap it (they have no network).
export const firebaseKeyCheck = {
  async verify(sa: RawServiceAccount): Promise<void> {
    await cert({ projectId: sa.project_id, clientEmail: sa.client_email, privateKey: sa.private_key } as ServiceAccount).getAccessToken();
  },
};

let loadedAt = 0;
let loadedVersion: string | undefined;
let readError: string | null = null;

const invalid = (message: string) => new ValidationError([{ field: 'serviceAccount', code: 'INVALID_FIREBASE_KEY', message }]);

/** Reads the saved key into the push adapter (start-up, and after a change). */
export async function loadFirebaseKey(force = false): Promise<void> {
  const doc = await FirebaseKeyModel.findOne({ key: 'FIREBASE' }).lean();
  loadedAt = Date.now();
  const version = doc?.sealedJson ? `${doc.privateKeyId ?? 'key'}-${doc.savedAt?.getTime() ?? 0}` : undefined;
  if (!force && version === loadedVersion) return;
  loadedVersion = version;
  if (!doc?.sealedJson || !version) {
    readError = null;
    setUploadedFirebaseKey(null);
    return;
  }
  const json = openSecret(doc.sealedJson);
  if (!json) {
    readError = 'The saved Firebase key could not be read on this server (its secret changed). Upload the key again.';
    console.error('[firebase-key] saved key could not be decrypted');
    setUploadedFirebaseKey(null);
    return;
  }
  readError = null;
  setUploadedFirebaseKey({ json, keyId: version });
}

/** Re-reads the key every minute or so, so every server copy picks up a change. */
export async function refreshFirebaseKeyIfStale(maxAgeMs = 60_000): Promise<void> {
  if (Date.now() - loadedAt < maxAgeMs) return;
  await loadFirebaseKey();
}

function parseServiceAccount(raw: string): RawServiceAccount {
  let sa: RawServiceAccount;
  try {
    sa = JSON.parse(raw) as RawServiceAccount;
  } catch {
    throw invalid('This is not a JSON file. Upload the .json file Firebase gave you.');
  }
  if (!sa || typeof sa !== 'object') throw invalid('This is not a Firebase key file.');
  if (sa.project_info || sa.client) {
    throw invalid('This is google-services.json, the file the apps use. The server needs a different file: Firebase Console → Project settings → Service accounts → Generate new private key.');
  }
  if (sa.type !== 'service_account' || !sa.project_id || !sa.client_email || !sa.private_key?.includes('PRIVATE KEY')) {
    throw invalid('This file is not a Firebase service-account key. Get it from Firebase Console → Project settings → Service accounts → Generate new private key.');
  }
  if (sa.project_id !== EXPECTED_FIREBASE_PROJECT) {
    throw invalid(`This key is for the Firebase project "${sa.project_id}", but the CityCalls apps use "${EXPECTED_FIREBASE_PROJECT}". Download the key from that project.`);
  }
  return sa;
}

export async function getFirebaseKeyStatus() {
  const doc = await FirebaseKeyModel.findOne({ key: 'FIREBASE' }).populate('savedBy', 'name').lean();
  const savedBy = doc?.savedBy as unknown as { name?: string } | undefined;
  return {
    ready: pushKeySource() !== null,
    source: pushKeySource(),
    // Why the server's own key (env or backend/secrets) is (not) used: READY,
    // NO_KEY, TURNED_OFF (FIREBASE_ENABLED=false), BAD_JSON or WRONG_PROJECT.
    envKey: envKeyState(),
    serverKey: serverKeyOrigin(),
    expectedProjectId: EXPECTED_FIREBASE_PROJECT,
    uploaded: doc?.sealedJson
      ? { projectId: doc.projectId, clientEmail: doc.clientEmail, savedAt: doc.savedAt, savedBy: savedBy?.name }
      : null,
    readError,
  };
}

export async function saveFirebaseKey(raw: string, actor: AccessTokenPayload) {
  const sa = parseServiceAccount(raw);
  try {
    await firebaseKeyCheck.verify(sa);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 160) : 'unknown error';
    throw invalid(`Google did not accept this key (${reason}). It may have been deleted in Firebase. Generate a new private key and upload that one.`);
  }
  const saved = await FirebaseKeyModel.findOneAndUpdate(
    { key: 'FIREBASE' },
    {
      $set: {
        sealedJson: sealSecret(JSON.stringify(sa)),
        projectId: sa.project_id,
        clientEmail: sa.client_email,
        privateKeyId: sa.private_key_id,
        savedBy: actor.sub,
        savedAt: new Date(),
      },
      $unset: { removedAt: 1, removedBy: 1 },
    },
    { upsert: true, new: true }
  );
  await logActivity({
    entityType: 'FIREBASE_KEY', entityId: String(saved._id), user: actor, action: 'UPDATED', module: 'notifications',
    newValue: { projectId: sa.project_id, clientEmail: sa.client_email, privateKeyId: sa.private_key_id },
  });
  await loadFirebaseKey(true);
  return getFirebaseKeyStatus();
}

export async function removeFirebaseKey(actor: AccessTokenPayload) {
  const doc = await FirebaseKeyModel.findOneAndUpdate(
    { key: 'FIREBASE' },
    { $unset: { sealedJson: 1 }, $set: { removedAt: new Date(), removedBy: actor.sub } },
    { new: false }
  ).lean();
  if (doc?.sealedJson) {
    await logActivity({
      entityType: 'FIREBASE_KEY', entityId: String(doc._id), user: actor, action: 'DELETED', module: 'notifications',
      oldValue: { projectId: doc.projectId, clientEmail: doc.clientEmail, privateKeyId: doc.privateKeyId },
    });
  }
  await loadFirebaseKey(true);
  return getFirebaseKeyStatus();
}
