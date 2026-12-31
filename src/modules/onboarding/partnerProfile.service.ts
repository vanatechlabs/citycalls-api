import { Types } from 'mongoose';
import { ValidationError } from '../../lib/errors';
import { assertCategoriesAndSkills, resolveSkills, skillCategories, skillLabels } from '../skills/skills.service';
import type { PartnerCertificate, PartnerProfile } from './partnerProfile';
import type { PartnerProfileInput } from './partner.validation';

// Turns what a form sent into the stored profile, and keeps the older fields
// (skills, certifications, availability, serviceAreas) saying the same thing
// for apps and screens that still read those.

const uniq = <T>(values: T[]) => [...new Set(values)];
const day = (value: unknown) => (value ? new Date(value as string).getTime() : 0);

const EMPTY: PartnerProfile = { businessCategories: [], skillKeys: [], certificates: [], preferredPincodes: [], localities: [], workingDays: [] };

/** A plain copy, whether it came from a document or a lean read. */
export function plainProfile(profile?: PartnerProfile | null): PartnerProfile | undefined {
  if (!profile) return undefined;
  const doc = profile as PartnerProfile & { toObject?: () => PartnerProfile };
  return { ...EMPTY, ...(typeof doc.toObject === 'function' ? doc.toObject() : doc) };
}

function mergeCertificates(input: NonNullable<PartnerProfileInput['certificates']>, saved: PartnerCertificate[], by: 'OFFICE' | 'PARTNER'): PartnerCertificate[] {
  return input.map((c) => {
    const before = saved.find((s) => (c._id ? String(s._id) === c._id : s.skillKey === c.skillKey && s.name === c.name));
    const same = !!before && before.name === c.name && (before.skillKey ?? '') === (c.skillKey ?? '')
      && day(before.expiresAt) === day(c.expiresAt) && day(before.issuedAt) === day(c.issuedAt) && String(before.fileId ?? '') === String(c.fileId ?? '');
    // Checked by the office stays checked, until something on it changes.
    const kept = same ? { status: before.status, note: before.note } : { status: 'PENDING' as const, note: undefined };
    const checked = by === 'OFFICE' && c.status ? { status: c.status, note: c.note ?? kept.note } : kept;
    if (checked.status === 'VERIFIED' && !same && c.expiresAt && c.expiresAt.getTime() < Date.now()) {
      throw new ValidationError([{ field: 'certificates', code: 'CERTIFICATE_EXPIRED', message: `"${c.name}" has expired, so it can't be marked as verified.` }]);
    }
    return {
      _id: before?._id ?? new Types.ObjectId(),
      name: c.name,
      ...(c.skillKey ? { skillKey: c.skillKey } : {}),
      ...(c.issuedAt ? { issuedAt: c.issuedAt } : {}),
      ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}),
      ...(c.fileId ? { fileId: new Types.ObjectId(c.fileId) } : {}),
      status: checked.status,
      ...(checked.note ? { note: checked.note } : {}),
    };
  });
}

/**
 * The profile to save. Keys the form left out keep their value. `approved`
 * limits a vendor's own people to the categories the office gave the vendor.
 */
export async function buildPartnerProfile(input: PartnerProfileInput, saved: PartnerProfile | undefined, by: 'OFFICE' | 'PARTNER', approved?: string[]): Promise<PartnerProfile> {
  const current = saved ?? EMPTY;
  const businessCategories = uniq(input.businessCategories ?? current.businessCategories);
  const skillKeys = uniq(input.skillKeys ?? current.skillKeys);
  await assertCategoriesAndSkills({ businessCategories, skillKeys }, current);
  const extra = approved && businessCategories.find((c) => !approved.includes(c) && !current.businessCategories.includes(c));
  if (extra) {
    throw new ValidationError([{ field: 'businessCategories', code: 'CATEGORY_NOT_APPROVED', message: 'Your company is not approved for this type of work yet. Ask the office to add it.' }]);
  }
  const certificates = input.certificates ? mergeCertificates(input.certificates, current.certificates, by) : current.certificates;
  const preferredPincodes = uniq(input.preferredPincodes ?? current.preferredPincodes);
  const localities = (input.localities ?? current.localities)
    .filter((l, i, all) => preferredPincodes.includes(l.pincode) && all.findIndex((o) => o.pincode === l.pincode && o.name === l.name) === i);
  const workingHours = input.workingHours === null ? undefined : input.workingHours ?? current.workingHours;
  return {
    businessCategories,
    skillKeys,
    certificates,
    preferredPincodes,
    localities,
    workingDays: uniq(input.workingDays ?? current.workingDays).sort((a, b) => a - b),
    ...(workingHours ? { workingHours: { start: workingHours.start, end: workingHours.end } } : {}),
    ...(input.experienceYears ?? current.experienceYears) !== undefined ? { experienceYears: input.experienceYears ?? current.experienceYears } : {},
    confirmedAt: new Date(),
  };
}

export const certificateFileIds = (profile: PartnerProfile): string[] => profile.certificates.filter((c) => c.fileId).map((c) => String(c.fileId));

// ─── Older fields ───────────────────────────────────────────────────────────

/** Skill names for old clients. Words the Skill Master doesn't know are kept. */
export async function legacySkills(profile: PartnerProfile, oldSkills: string[] = []): Promise<string[]> {
  const [labels, { unmatched }] = await Promise.all([skillLabels(profile.skillKeys), resolveSkills(oldSkills)]);
  return uniq([...profile.skillKeys.map((key) => labels.get(key) ?? key), ...unmatched]);
}

const WEEK = [0, 1, 2, 3, 4, 5, 6];
export const legacyAvailability = (profile: PartnerProfile) => WEEK.map((d) => ({ day: d, available: !profile.workingDays.length || profile.workingDays.includes(d) }));

/** [] = every day, which is also what an all-on week means. */
export function workingDaysOf(availability: { day: number; available: boolean }[]): number[] {
  const off = availability.filter((a) => a.available === false).map((a) => a.day);
  return off.length ? WEEK.filter((d) => !off.includes(d)) : [];
}

/**
 * An older app or screen changed only the older fields: the profile follows,
 * so the assignment rules don't keep using what the person just changed.
 */
export async function profileAfterOldEdit(
  saved: PartnerProfile | undefined,
  edit: { skills?: string[]; pinCodes?: string[]; availability?: { day: number; available: boolean }[] },
  /** Set for a vendor's own edit: skills outside these categories need the office first. */
  approved?: string[],
): Promise<PartnerProfile> {
  const next: PartnerProfile = { ...EMPTY, ...saved };
  if (edit.skills) {
    const { keys } = await resolveSkills(edit.skills);
    const categories = await skillCategories(keys);
    const allowed = keys.filter((key) => !approved || next.skillKeys.includes(key) || categories.get(key)?.some((c) => approved.includes(c)));
    next.skillKeys = allowed;
    for (const key of allowed) {
      const of = (categories.get(key) ?? []).filter((c) => !approved || approved.includes(c));
      if (!of.some((c) => next.businessCategories.includes(c))) next.businessCategories = uniq([...next.businessCategories, ...of]);
    }
  }
  if (edit.pinCodes) {
    next.preferredPincodes = uniq(edit.pinCodes);
    next.localities = next.localities.filter((l) => next.preferredPincodes.includes(l.pincode));
  }
  if (edit.availability) next.workingDays = workingDaysOf(edit.availability);
  return next;
}
