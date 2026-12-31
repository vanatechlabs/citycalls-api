import { Schema, Types } from 'mongoose';
import { ValidationError } from '../../lib/errors';
import { indiaDay } from '../../lib/indiaDate';
import { openSecret, sealSecret } from '../../lib/secretBox';

// ID details and papers of a partner: a vendor's owner, a vendor's technician
// or an employee. PAN and licence number are kept encrypted with a masked copy
// for screens; of the Aadhaar only the last four digits are ever kept. The
// pictures themselves are private files (modules/files/privateFiles.ts).

/** Papers with a check of their own. A vendor's checks are in Vendor.kyc, everyone else's in `checks` here. */
export const CHECKED_PAPERS = ['pan', 'aadhaar', 'drivingLicence'] as const;
export type CheckedPaper = (typeof CHECKED_PAPERS)[number];
export type IdentityPaper = CheckedPaper | 'photo' | 'gst' | 'bank';
export const PAPER_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export interface PaperCheck { status: (typeof PAPER_STATUSES)[number]; note?: string; by?: Types.ObjectId; at?: Date }
/** A picture that was replaced. It stays readable for the office. */
export interface ReplacedPaper { paper: IdentityPaper; side: 'FRONT' | 'BACK'; fileId: Types.ObjectId; at: Date }

export interface DrivingLicence {
  numberMasked: string;
  numberSealed?: string;
  /** Last valid day in India, YYYY-MM-DD. */
  expiresAt: string;
  fileId?: Types.ObjectId;
  backFileId?: Types.ObjectId;
}

export interface PartnerIdentity {
  panMasked?: string;
  panSealed?: string;
  aadhaarLast4?: string;
  panFileId?: Types.ObjectId;
  aadhaarFileId?: Types.ObjectId;
  aadhaarBackFileId?: Types.ObjectId;
  drivingLicence?: DrivingLicence;
  /** Vendor companies only. The photo of an employee or technician is public (profilePhotoFileId). */
  photoFileId?: Types.ObjectId;
  gstFileId?: Types.ObjectId;
  bankFileId?: Types.ObjectId;
  checks?: Partial<Record<CheckedPaper, PaperCheck>>;
  replaced?: ReplacedPaper[];
}

const file = { type: Schema.Types.ObjectId, ref: 'File' };
const check = new Schema<PaperCheck>({
  status: { type: String, enum: PAPER_STATUSES, default: 'PENDING' },
  note: { type: String, trim: true, maxlength: 300 },
  by: { type: Schema.Types.ObjectId, ref: 'User' },
  at: Date,
}, { _id: false });

export const partnerIdentitySchema = new Schema<PartnerIdentity>(
  {
    panMasked: String,
    panSealed: { type: String, select: false },
    aadhaarLast4: { type: String, match: /^\d{4}$/ },
    panFileId: file,
    aadhaarFileId: file,
    aadhaarBackFileId: file,
    drivingLicence: {
      type: new Schema<DrivingLicence>({
        numberMasked: String,
        numberSealed: { type: String, select: false },
        expiresAt: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
        fileId: file,
        backFileId: file,
      }, { _id: false }),
      required: false,
    },
    photoFileId: file,
    gstFileId: file,
    bankFileId: file,
    checks: { type: new Schema({ pan: check, aadhaar: check, drivingLicence: check }, { _id: false }), required: false },
    replaced: { type: [new Schema<ReplacedPaper>({ paper: String, side: String, fileId: file, at: Date }, { _id: false })], default: undefined },
  },
  { _id: false },
);

/** For a read that hands the identity on to another record, with the encrypted numbers. */
export const WHOLE_IDENTITY = '+identity +identity.panSealed +identity.drivingLicence.numberSealed';

// ─── Masking ────────────────────────────────────────────────────────────────

/** "ABCDE1234F" → "ABCxxxxx4F". Empty stays empty; a masked one stays as it is. */
export const maskPan = (pan?: string | null): string => (!pan ? '' : isMasked(pan) ? pan : `${pan.slice(0, 3)}${'x'.repeat(Math.max(0, pan.length - 5))}${pan.slice(-2)}`);

/** Always shows at most the last four digits, so the length of the number stays hidden too. */
export const maskAccount = (account?: string | null): string => (!account ? '' : `••••${account.slice(-4)}`);

/** A masked value coming back from a form means "not changed". No real PAN has five X in the middle. */
export const isMasked = (value?: string | null): boolean => /[•*]|^.{3}x{5}/i.test(value ?? '');

/** "MH1220110012345" → "MH12xxxxxxxxx45". */
const maskLicence = (number: string) => `${number.slice(0, 4)}${'x'.repeat(number.length - 6)}${number.slice(-2)}`;
export const isMaskedLicence = (value?: string | null): boolean => /[•*]|x{6}/i.test(value ?? '');

// ─── The driving licence ────────────────────────────────────────────────────

const SOON_MS = 30 * 86_400_000;
export type Validity = 'VALID' | 'EXPIRING' | 'EXPIRED';

/** How a paper with this last day stands today in India. */
export function validityOf(lastDay: string, now = new Date()): Validity {
  if (lastDay < indiaDay(now)) return 'EXPIRED';
  return lastDay <= indiaDay(new Date(now.getTime() + SOON_MS)) ? 'EXPIRING' : 'VALID';
}

export const licenceView = (licence?: DrivingLicence | null) => (!licence?.expiresAt ? null : {
  numberMasked: licence.numberMasked,
  expiresAt: licence.expiresAt,
  fileId: idOrNull(licence.fileId),
  backFileId: idOrNull(licence.backFileId),
  status: validityOf(licence.expiresAt),
});

export interface LicenceInput { number?: string; expiresAt?: string; fileId?: string; backFileId?: string | null }

/** Number, last day and picture belong together: with one of them all three are needed, counting what is saved. */
function licenceFields(input: LicenceInput | null | undefined, saved: DrivingLicence | undefined, at: string): Partial<DrivingLicence> | undefined {
  if (!input || !(input.number || input.expiresAt || input.fileId || input.backFileId || input.backFileId === null)) return undefined;
  const typed = input.number && !isMaskedLicence(input.number) ? input.number : undefined;
  if (!saved && !(typed || input.number || input.expiresAt || input.fileId || input.backFileId)) return undefined;
  const wrong = (field: string, code: string, message: string) => new ValidationError([{ field: `${at}drivingLicence.${field}`, code, message }]);
  if (!typed && !saved) throw wrong('number', 'LICENCE_INCOMPLETE', input.number ? 'Enter the full licence number' : 'Enter the number on the driving licence');
  const expiresAt = input.expiresAt ?? saved?.expiresAt;
  if (!expiresAt) throw wrong('expiresAt', 'LICENCE_INCOMPLETE', 'Enter until when the driving licence is valid');
  if (!(input.fileId ?? saved?.fileId)) throw wrong('fileId', 'LICENCE_INCOMPLETE', 'Add a photo or PDF of the driving licence');
  const isNew = !saved || !!typed || expiresAt !== saved.expiresAt;
  // One that ran out after it was saved must not block other changes on the form.
  if (isNew && validityOf(expiresAt) === 'EXPIRED') throw wrong('expiresAt', 'LICENCE_EXPIRED', 'This driving licence has expired. Add the renewed one, or leave the licence empty.');
  return {
    ...(typed ? { numberMasked: maskLicence(typed), numberSealed: sealSecret(typed) } : {}),
    ...(input.expiresAt ? { expiresAt } : {}),
    ...(input.fileId ? { fileId: new Types.ObjectId(input.fileId) } : {}),
    ...(input.backFileId ? { backFileId: new Types.ObjectId(input.backFileId) } : {}),
  };
}

// ─── Saving ─────────────────────────────────────────────────────────────────

const FILE_FIELDS = ['panFileId', 'aadhaarFileId', 'aadhaarBackFileId', 'photoFileId', 'gstFileId', 'bankFileId'] as const;
/** Where each picture is kept. */
export const PAPER_FILES: { paper: IdentityPaper; side: 'FRONT' | 'BACK'; path: string }[] = [
  { paper: 'pan', side: 'FRONT', path: 'panFileId' },
  { paper: 'aadhaar', side: 'FRONT', path: 'aadhaarFileId' },
  { paper: 'aadhaar', side: 'BACK', path: 'aadhaarBackFileId' },
  { paper: 'drivingLicence', side: 'FRONT', path: 'drivingLicence.fileId' },
  { paper: 'drivingLicence', side: 'BACK', path: 'drivingLicence.backFileId' },
  { paper: 'photo', side: 'FRONT', path: 'photoFileId' },
  { paper: 'gst', side: 'FRONT', path: 'gstFileId' },
  { paper: 'bank', side: 'FRONT', path: 'bankFileId' },
];

/** null on a back side takes it away, e.g. when the new paper has only one side. */
export interface IdentityInput {
  panNumber?: string; aadhaarLast4?: string; panFileId?: string; aadhaarFileId?: string; aadhaarBackFileId?: string | null;
  photoFileId?: string; gstFileId?: string; bankFileId?: string; drivingLicence?: LicenceInput | null;
}

const at = (identity: PartnerIdentity | null | undefined, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], identity ?? undefined);

/**
 * What a form changes; anything it left out is not touched. A new record
 * stores `fields`. An existing one takes `update()`, which also keeps the
 * replaced pictures in the history and sends a checked paper back for a look.
 */
export function identityChange(input: IdentityInput, saved?: PartnerIdentity | null, options: { errorsAt?: string } = {}) {
  const typedPan = input.panNumber && !isMasked(input.panNumber) ? input.panNumber : undefined;
  const licence = licenceFields(input.drivingLicence, saved?.drivingLicence, options.errorsAt ?? 'identity.');
  const fields: PartnerIdentity = {
    ...(typedPan ? { panMasked: maskPan(typedPan), panSealed: sealSecret(typedPan) } : {}),
    ...(input.aadhaarLast4 ? { aadhaarLast4: input.aadhaarLast4 } : {}),
    ...Object.fromEntries(FILE_FIELDS.filter((key) => input[key]).map((key) => [key, new Types.ObjectId(input[key]!)])),
    ...(licence && Object.keys(licence).length ? { drivingLicence: licence as DrivingLicence } : {}),
  };
  const removed = [
    ...(input.aadhaarBackFileId === null ? ['aadhaarBackFileId'] : []),
    ...(input.drivingLicence?.backFileId === null ? ['drivingLicence.backFileId'] : []),
  ].filter((path) => at(saved, path));

  const changed = new Set<IdentityPaper>();
  const replaced: ReplacedPaper[] = [];
  for (const { paper, side, path } of PAPER_FILES) {
    const [before, after] = [at(saved, path), at(fields, path)];
    if (!removed.includes(path) && (!after || String(after) === String(before ?? ''))) continue;
    changed.add(paper);
    if (before) replaced.push({ paper, side, fileId: before as Types.ObjectId, at: new Date() });
  }
  // The form sends the masked number back when it stays the same, so a typed one is a new one.
  if (typedPan) changed.add('pan');
  if (input.aadhaarLast4 && input.aadhaarLast4 !== saved?.aadhaarLast4) changed.add('aadhaar');
  if (licence?.numberMasked || (licence?.expiresAt && licence.expiresAt !== saved?.drivingLicence?.expiresAt)) changed.add('drivingLicence');

  const { drivingLicence, ...plain } = fields;
  return {
    fields,
    changed: [...changed],
    fileIds: PAPER_FILES.map(({ path }) => at(fields, path)).filter(Boolean).map(String),
    /** `checks` = the checks of today and where they are kept. */
    update(checks: { saved?: Partial<Record<string, PaperCheck | undefined>> | null; path: string } = { saved: saved?.checks, path: 'identity.checks' }) {
      const again = CHECKED_PAPERS.filter((paper) => changed.has(paper) && checks.saved?.[paper]);
      return {
        $set: {
          ...Object.fromEntries(Object.entries(plain).map(([key, value]) => [`identity.${key}`, value])),
          ...Object.fromEntries(Object.entries(drivingLicence ?? {}).map(([key, value]) => [`identity.drivingLicence.${key}`, value])),
          ...Object.fromEntries(again.map((paper) => [`${checks.path}.${paper}`, { status: 'PENDING', note: 'Changed after review', at: new Date() }])),
        } as Record<string, unknown>,
        ...(removed.length ? { $unset: Object.fromEntries(removed.map((path) => [`identity.${path}`, 1])) } : {}),
        ...(replaced.length ? { $push: { 'identity.replaced': { $each: replaced } } } : {}),
      };
    },
  };
}
export type IdentityChange = ReturnType<typeof identityChange>;

const idOrNull = (id: unknown): string | null => (id ? String(id) : null);

/** What a permitted screen may see. */
export function identityView(identity?: PartnerIdentity | null) {
  return {
    panMasked: identity?.panMasked ?? '',
    aadhaarLast4: identity?.aadhaarLast4 ?? '',
    panFileId: idOrNull(identity?.panFileId),
    aadhaarFileId: idOrNull(identity?.aadhaarFileId),
    aadhaarBackFileId: idOrNull(identity?.aadhaarBackFileId),
    photoFileId: idOrNull(identity?.photoFileId),
    gstFileId: idOrNull(identity?.gstFileId),
    bankFileId: idOrNull(identity?.bankFileId),
    drivingLicence: licenceView(identity?.drivingLicence),
  };
}

export const openPan = (identity?: PartnerIdentity | null): string | null => (identity?.panSealed ? openSecret(identity.panSealed) : null);
