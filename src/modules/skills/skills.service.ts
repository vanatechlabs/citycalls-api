import { Types } from 'mongoose';
import { MasterModel } from '../config/master.model';
import { ServiceModel } from '../catalog/catalog.model';
import { EmployeeModel } from '../employees/employees.model';
import { VendorModel, VendorTechnicianModel } from '../vendors/vendors.model';
import { ServiceRequestModel } from '../service-requests/serviceRequests.model';
import { VendorSignupModel } from '../vendor-app/vendorApp.model';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors';
import { logActivity } from '../../lib/auditLog';
import { AccessTokenPayload } from '../../lib/jwt';
import type { PartnerCertificate } from '../onboarding/partnerProfile';
import { businessCategoryKeys, listBusinessCategories } from './businessCategory';

// The Skill Master: SKILL masters with meta { businessCategories,
// certificateRequired, aliases?, archivedAt? }. A skill's key never changes,
// because partners, services and jobs store it.

export interface SkillMeta {
  businessCategories?: string[];
  certificateRequired?: boolean;
  /** Other words people used for this skill before the master existed. */
  aliases?: string[];
  archivedAt?: Date | string;
}

interface SkillRow {
  _id: Types.ObjectId;
  key: string;
  label: string;
  meta?: unknown;
  active: boolean;
  sortOrder?: number;
}

const metaOf = (row: { meta?: unknown }): SkillMeta => (row.meta ?? {}) as SkillMeta;

/** "RO / Water-Purifier" and "ro water purifier" are the same skill. */
const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

const loadSkills = () => MasterModel.find({ masterType: 'SKILL' }).sort({ sortOrder: 1, label: 1 }).lean<SkillRow[]>();

/** Every spelling → key. Keys win over labels, labels over aliases. */
function nameIndex(rows: SkillRow[]): Map<string, string> {
  const index = new Map<string, string>();
  const put = (name: string, key: string) => { const n = norm(name); if (n && !index.has(n)) index.set(n, key); };
  for (const row of rows) put(row.key, row.key);
  for (const row of rows) put(row.label, row.key);
  for (const row of rows) for (const alias of metaOf(row).aliases ?? []) put(alias, row.key);
  return index;
}

/** Splits free text into known skill keys and the words that match nothing. */
export async function resolveSkills(values: string[]): Promise<{ keys: string[]; unmatched: string[] }> {
  const wanted = (values ?? []).filter((v) => typeof v === 'string' && v.trim());
  if (!wanted.length) return { keys: [], unmatched: [] };
  const index = nameIndex(await loadSkills());
  const keys = new Set<string>();
  const unmatched = new Set<string>();
  for (const value of wanted) {
    const key = index.get(norm(value));
    if (key) keys.add(key); else unmatched.add(value.trim());
  }
  return { keys: [...keys], unmatched: [...unmatched] };
}

/** SKILL keys for a mix of keys, names and old free text (case-insensitive). Unknown words are left out. */
export async function resolveSkillKeys(values: string[]): Promise<string[]> {
  return (await resolveSkills(values)).keys;
}

/** Which of these skills need a verified certificate before the partner may do the job. */
export async function certificateRequiredSkills(keys: string[]): Promise<string[]> {
  if (!keys.length) return [];
  const rows = await MasterModel.find({ masterType: 'SKILL', key: { $in: keys }, 'meta.certificateRequired': true }).select('key').lean();
  return rows.map((r) => r.key);
}

/** Names to show for skill keys; an unknown key shows as itself. */
export async function skillLabels(keys: string[]): Promise<Map<string, string>> {
  const rows = keys.length ? await MasterModel.find({ masterType: 'SKILL', key: { $in: keys } }).select('key label').lean() : [];
  const labels = new Map(rows.map((r) => [r.key, r.label]));
  return new Map(keys.map((key) => [key, labels.get(key) ?? key]));
}

/** What the sign-up forms offer: active categories, and the active skills of each. */
export async function getOnboardingOptions() {
  const [businessCategories, rows] = await Promise.all([listBusinessCategories(), loadSkills()]);
  const keys = new Set(businessCategories.map((c) => c.key));
  return {
    businessCategories,
    skills: rows
      .filter((r) => r.active !== false && !metaOf(r).archivedAt)
      .map((r) => ({
        key: r.key,
        label: r.label,
        businessCategories: (metaOf(r).businessCategories ?? []).filter((k) => keys.has(k)),
        certificateRequired: metaOf(r).certificateRequired === true,
      }))
      .filter((s) => s.businessCategories.length > 0),
  };
}

/**
 * Checks what a form sent against the masters: categories must exist, and
 * each skill must belong to one of the chosen categories.
 */
export async function assertCategoriesAndSkills(input: { businessCategories: string[]; skillKeys: string[] }, keep: { businessCategories?: string[]; skillKeys?: string[] } = {}) {
  const [known, rows] = await Promise.all([businessCategoryKeys(), loadSkills()]);
  const badCategory = input.businessCategories.find((k) => !known.includes(k) && !keep.businessCategories?.includes(k));
  if (badCategory) throw new ValidationError([{ field: 'businessCategories', code: 'UNKNOWN_CATEGORY', message: `"${badCategory}" is not a category we work in. Pick one from the list.` }]);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  for (const key of input.skillKeys) {
    const row = byKey.get(key);
    // A skill the partner already had stays allowed after it is switched off or archived.
    const already = keep.skillKeys?.includes(key);
    if (!row || ((row.active === false || metaOf(row).archivedAt) && !already)) {
      throw new ValidationError([{ field: 'skillKeys', code: 'UNKNOWN_SKILL', message: `"${row?.label ?? key}" is not a skill you can pick right now.` }]);
    }
    if (!already && !(metaOf(row).businessCategories ?? []).some((c) => input.businessCategories.includes(c))) {
      throw new ValidationError([{ field: 'skillKeys', code: 'SKILL_NOT_IN_CATEGORY', message: `"${row.label}" does not belong to the chosen categories.` }]);
    }
  }
}

// ─── Who has a skill ────────────────────────────────────────────────────────

export type SkillPartnerKind = 'EMPLOYEE' | 'VENDOR_TECHNICIAN' | 'VENDOR';

export interface SkillPartner {
  kind: SkillPartnerKind;
  id: string;
  userId?: string;
  vendorId?: string;
  name: string;
  mobile?: string;
  vendorName?: string;
  active: boolean;
  certificate: { status: PartnerCertificate['status']; expiresAt?: Date; expired: boolean } | null;
}

interface PartnerSkillRow { partnerProfile?: { skillKeys?: string[]; certificates?: PartnerCertificate[] }; skills?: string[] }

/** Keys a partner holds. Records from before the profile existed only have free text. */
const partnerKeys = (row: PartnerSkillRow, index: Map<string, string>): Set<string> => new Set([
  ...(row.partnerProfile?.skillKeys ?? []),
  ...(row.skills ?? []).map((s) => index.get(norm(s))).filter((k): k is string => !!k),
]);

async function partnerSkillRows() {
  const [employees, technicians, vendors] = await Promise.all([
    EmployeeModel.find().select('skills partnerProfile.skillKeys').lean(),
    VendorTechnicianModel.find().select('skills partnerProfile.skillKeys').lean(),
    VendorModel.find().select('skills partnerProfile.skillKeys').lean(),
  ]);
  return [...employees, ...technicians, ...vendors] as PartnerSkillRow[];
}

function toView(row: SkillRow, partners = 0) {
  const meta = metaOf(row);
  return {
    id: String(row._id),
    key: row.key,
    label: row.label,
    businessCategories: meta.businessCategories ?? [],
    certificateRequired: meta.certificateRequired === true,
    active: row.active !== false,
    archived: !!meta.archivedAt,
    partners,
  };
}

/** `counts: false` (customers, field staff) leaves out how many partners have each skill, and what is switched off. */
export async function listSkills(params: { businessCategory?: string; q?: string; active?: boolean; archived?: boolean }, counts = true) {
  const [rows, partners] = await Promise.all([loadSkills(), counts ? partnerSkillRows() : []]);
  const index = nameIndex(rows);
  const count = new Map<string, number>();
  for (const partner of partners) for (const key of partnerKeys(partner, index)) count.set(key, (count.get(key) ?? 0) + 1);
  const q = params.q?.trim().toLowerCase();
  return rows
    .map((row) => toView(row, count.get(row.key) ?? 0))
    .filter((s) => counts || (s.active && !s.archived))
    .filter((s) => !params.businessCategory || s.businessCategories.includes(params.businessCategory))
    .filter((s) => params.active === undefined || s.active === params.active)
    .filter((s) => params.archived === undefined || s.archived === params.archived)
    .filter((s) => !q || s.label.toLowerCase().includes(q) || s.key.toLowerCase().includes(q));
}

async function findSkill(id: string): Promise<SkillRow> {
  const row = Types.ObjectId.isValid(id) ? await MasterModel.findOne({ _id: id, masterType: 'SKILL' }).lean<SkillRow>() : null;
  if (!row) throw new NotFoundError('Skill not found');
  return row;
}

type LeanUser = { _id: Types.ObjectId; name: string; mobile: string; status: string } | null;

export async function listSkillPartners(id: string): Promise<SkillPartner[]> {
  const skill = await findSkill(id);
  const index = nameIndex(await loadSkills());
  const [employees, technicians, vendors] = await Promise.all([
    EmployeeModel.find().select('userId skills active partnerProfile').populate<{ userId: LeanUser }>('userId', 'name mobile status').lean(),
    VendorTechnicianModel.find().select('userId vendorId skills active partnerProfile').populate<{ userId: LeanUser }>('userId', 'name mobile status')
      .populate<{ vendorId: { _id: Types.ObjectId; companyName: string } | null }>('vendorId', 'companyName').lean(),
    VendorModel.find().select('companyName contactPersons skills active blacklisted partnerProfile').lean(),
  ]);
  const has = (row: PartnerSkillRow) => partnerKeys(row, index).has(skill.key);
  const certificate = (row: PartnerSkillRow): SkillPartner['certificate'] => {
    const mine = (row.partnerProfile?.certificates ?? []).filter((c) => c.skillKey === skill.key);
    const best = mine.find((c) => c.status === 'VERIFIED') ?? mine[0];
    if (!best) return null;
    return { status: best.status, expiresAt: best.expiresAt, expired: !!best.expiresAt && best.expiresAt.getTime() < Date.now() };
  };
  const list: SkillPartner[] = [
    ...employees.filter(has).map((e) => ({
      kind: 'EMPLOYEE' as const, id: String(e._id), userId: e.userId ? String(e.userId._id) : undefined,
      name: e.userId?.name ?? 'Login removed', mobile: e.userId?.mobile, active: e.active !== false && e.userId?.status === 'ACTIVE', certificate: certificate(e),
    })),
    ...technicians.filter(has).map((t) => ({
      kind: 'VENDOR_TECHNICIAN' as const, id: String(t._id), userId: t.userId ? String(t.userId._id) : undefined,
      vendorId: t.vendorId ? String(t.vendorId._id) : undefined, vendorName: t.vendorId?.companyName,
      name: t.userId?.name ?? 'Login removed', mobile: t.userId?.mobile, active: t.active !== false && t.userId?.status === 'ACTIVE', certificate: certificate(t),
    })),
    ...vendors.filter(has).map((v) => ({
      kind: 'VENDOR' as const, id: String(v._id), vendorId: String(v._id), name: v.companyName, mobile: v.contactPersons?.[0]?.mobile,
      active: v.active !== false && !v.blacklisted, certificate: certificate(v),
    })),
  ];
  return list.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

// ─── Changes ────────────────────────────────────────────────────────────────

const slug = (label: string) => label.toUpperCase().replace(/&/g, ' ').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

async function assertLabelFree(label: string, exceptId?: string) {
  const wanted = norm(label);
  const clash = (await loadSkills()).find((s) => String(s._id) !== exceptId && (norm(s.label) === wanted || norm(s.key) === wanted));
  if (clash) {
    throw new ConflictError(metaOf(clash).archivedAt
      ? `"${clash.label}" already exists but is archived. Restore it instead.`
      : `"${clash.label}" is already in the list.`, 'SKILL_EXISTS');
  }
}

async function assertCategories(keys: string[], keep: string[] = []) {
  if (!keys.length) throw new ValidationError([{ field: 'businessCategories', code: 'REQUIRED', message: 'Pick at least one category for this skill.' }]);
  const known = await businessCategoryKeys();
  const bad = keys.find((k) => !known.includes(k) && !keep.includes(k));
  if (bad) throw new ValidationError([{ field: 'businessCategories', code: 'UNKNOWN_CATEGORY', message: `"${bad}" is not a business category.` }]);
}

const audit = (user: AccessTokenPayload, id: string, action: string, oldValue?: unknown, newValue?: unknown) =>
  logActivity({ entityType: 'SKILL', entityId: id, user, action, module: 'config', oldValue, newValue });

export async function createSkill(input: { label: string; businessCategories: string[]; certificateRequired?: boolean; active?: boolean }, actor: AccessTokenPayload) {
  const businessCategories = [...new Set(input.businessCategories)];
  await assertCategories(businessCategories);
  await assertLabelFree(input.label);
  const base = slug(input.label);
  if (!base) throw new ValidationError([{ field: 'label', code: 'INVALID_NAME', message: 'Use letters or numbers in the skill name.' }]);
  try {
    const created = await MasterModel.create({
      masterType: 'SKILL', key: base, label: input.label.trim(), active: input.active ?? true,
      sortOrder: await MasterModel.countDocuments({ masterType: 'SKILL' }),
      meta: { businessCategories, certificateRequired: input.certificateRequired ?? false },
    });
    const view = toView(created as unknown as SkillRow);
    await audit(actor, view.id, 'SKILL_CREATED', undefined, view);
    return view;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictError('A skill with this name already exists.', 'SKILL_EXISTS');
    throw error;
  }
}

export async function updateSkill(id: string, input: { label?: string; businessCategories?: string[]; certificateRequired?: boolean; active?: boolean }, actor: AccessTokenPayload) {
  const before = await findSkill(id);
  const meta = metaOf(before);
  if (meta.archivedAt && input.active === true) throw new ConflictError('This skill is archived. Ask a Super Admin to restore it first.', 'SKILL_ARCHIVED');
  const set: Record<string, unknown> = {};
  if (input.label !== undefined && input.label.trim() !== before.label) {
    await assertLabelFree(input.label, id);
    set.label = input.label.trim();
    // Records typed with the old name must still find this skill.
    set['meta.aliases'] = [...new Set([...(meta.aliases ?? []), before.label])];
  }
  if (input.businessCategories) {
    const keys = [...new Set(input.businessCategories)];
    await assertCategories(keys, meta.businessCategories);
    set['meta.businessCategories'] = keys;
  }
  if (input.certificateRequired !== undefined) set['meta.certificateRequired'] = input.certificateRequired;
  if (input.active !== undefined) set.active = input.active;
  if (!Object.keys(set).length) return toView(before);
  const after = await MasterModel.findOneAndUpdate({ _id: id, masterType: 'SKILL' }, { $set: set }, { new: true, runValidators: true }).lean<SkillRow>();
  if (!after) throw new NotFoundError('Skill not found');
  const view = toView(after);
  await audit(actor, id, 'SKILL_UPDATED', toView(before), view);
  return view;
}

/** Out of every list, but partners and old jobs that have it keep it. */
export async function setSkillArchived(id: string, archived: boolean, actor: AccessTokenPayload) {
  await findSkill(id);
  const after = await MasterModel.findOneAndUpdate(
    { _id: id, masterType: 'SKILL' },
    archived ? { $set: { active: false, 'meta.archivedAt': new Date() } } : { $set: { active: true }, $unset: { 'meta.archivedAt': 1 } },
    { new: true },
  ).lean<SkillRow>();
  if (!after) throw new NotFoundError('Skill not found');
  await audit(actor, id, archived ? 'SKILL_ARCHIVED' : 'SKILL_RESTORED');
  return toView(after);
}

/** What still uses a skill. Counted from every place that can store one. */
export async function skillUsage(key: string) {
  const index = nameIndex(await loadSkills());
  const partners = (await partnerSkillRows()).filter((p) => partnerKeys(p, index).has(key)).length;
  const services = (await ServiceModel.find({ 'requiredSkills.0': { $exists: true } }).select('requiredSkills').lean())
    .filter((s) => s.requiredSkills.some((v) => v === key || index.get(norm(v)) === key)).map((s) => s._id);
  const [jobs, applications] = await Promise.all([
    // Raw collection: jobs may carry their own copy of the skills they needed.
    ServiceRequestModel.collection.countDocuments({ $or: [{ requiredSkills: key }, { requiredSkillKeys: key }, ...(services.length ? [{ serviceId: { $in: services } }] : [])] }),
    VendorSignupModel.countDocuments({ 'partnerProfile.skillKeys': key, status: 'PENDING' }),
  ]);
  return { partners, services: services.length, jobs, applications };
}

/** Throws 409 SKILL_IN_USE while any partner, service or job still has the skill. */
export async function assertSkillNotInUse(skill: { key: string; label: string }): Promise<void> {
  const usage = await skillUsage(skill.key);
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const used = [
    usage.partners && plural(usage.partners, 'partner'),
    usage.services && plural(usage.services, 'service'),
    usage.jobs && plural(usage.jobs, 'job'),
    usage.applications && plural(usage.applications, 'open application'),
  ].filter(Boolean);
  if (used.length) throw new ConflictError(`"${skill.label}" is used by ${used.join(', ')}, so it can't be deleted. Archive it instead.`, 'SKILL_IN_USE');
}

export async function deleteSkill(id: string, actor: AccessTokenPayload) {
  const skill = await findSkill(id);
  await assertSkillNotInUse(skill);
  await MasterModel.deleteOne({ _id: id, masterType: 'SKILL' });
  await audit(actor, id, 'SKILL_DELETED', toView(skill));
}

/** The categories each skill belongs to. */
export async function skillCategories(keys: string[]): Promise<Map<string, string[]>> {
  const rows = keys.length ? await MasterModel.find({ masterType: 'SKILL', key: { $in: keys } }).select('key meta').lean<SkillRow[]>() : [];
  return new Map(rows.map((r) => [r.key, metaOf(r).businessCategories ?? []]));
}
