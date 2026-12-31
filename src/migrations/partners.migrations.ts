import { Types } from 'mongoose';
import { isPincode } from '../lib/pincodeAdapter';
import { MasterModel } from '../modules/config/master.model';
import { normalizePhone } from '../modules/customer-profiles/customerProfile.sync';
import { jobStatusesIn } from '../modules/customer-profiles/requestStatus';
import { EmployeeModel } from '../modules/employees/employees.model';
import { identityChange } from '../modules/onboarding/partnerIdentity';
import { PartnerProfile } from '../modules/onboarding/partnerProfile';
import { profileAfterOldEdit } from '../modules/onboarding/partnerProfile.service';
import { ServiceRequestModel } from '../modules/service-requests/serviceRequests.model';
import { businessCategoriesOfServices, DEFAULT_BUSINESS_CATEGORIES, businessCategoryOfMaster } from '../modules/skills/businessCategory';
import { STARTER_SKILLS } from '../modules/skills/starterSkills';
import { CUSTOMER_ROLES } from '../modules/users/mobile';
import { createPartnerLogin, PartnerLoginInput } from '../modules/users/partnerLogin';
import { IUser, UserModel } from '../modules/users/users.model';
import { VendorSignupModel } from '../modules/vendor-app/vendorApp.model';
import { VendorModel, VendorTechnicianModel } from '../modules/vendors/vendors.model';
import type { Migration } from './runner';

/** Inserts masters that aren't there yet; one the office already has stays as it is. */
async function insertMissingMasters(rows: { masterType: string; key: string; label: string; sortOrder: number; meta: Record<string, unknown> }[]) {
  let added = 0;
  for (const { masterType, key, ...rest } of rows) {
    const result = await MasterModel.updateOne({ masterType, key }, { $setOnInsert: { ...rest, active: true } }, { upsert: true });
    added += result.upsertedCount;
  }
  return added;
}

async function createBusinessCategories() {
  const added = await insertMissingMasters(DEFAULT_BUSINESS_CATEGORIES.map((c, i) => ({
    masterType: 'BUSINESS_CATEGORY', key: c.key, label: c.label, sortOrder: i, meta: { description: c.description },
  })));
  return { added };
}

async function linkServiceCategories() {
  const categories = await MasterModel.find({ masterType: 'SERVICE_CATEGORY' }).select('key label meta').lean();
  const linked: Record<string, string> = {};
  for (const category of categories) {
    const meta = category.meta as { businessCategory?: unknown } | null | undefined;
    if (typeof meta?.businessCategory === 'string' && meta.businessCategory) continue;
    const businessCategory = businessCategoryOfMaster(category);
    // Some old masters have meta: null, which a dotted $set can't write into.
    await MasterModel.updateOne({ _id: category._id }, { $set: meta ? { 'meta.businessCategory': businessCategory } : { meta: { businessCategory } } });
    linked[category.key] = businessCategory;
  }
  return { linked };
}

async function createStarterSkills() {
  const added = await insertMissingMasters(STARTER_SKILLS.map((s, i) => ({
    masterType: 'SKILL', key: s.key, label: s.label, sortOrder: i,
    meta: { businessCategories: s.businessCategories, certificateRequired: false, ...(s.aliases ? { aliases: s.aliases } : {}) },
  })));
  return { added };
}

// ─── Older people data ──────────────────────────────────────────────────────

/**
 * Mobiles saved as "+91 98…" or "098…" become 10 digits, the way sign-in looks
 * them up. Work logins go first. When two logins turn out to have the same
 * number nothing is merged: the second keeps its spelling and is reported by
 * id, for the office to sort out under Staff & Team Members.
 */
async function normaliseMobiles() {
  const odd = await UserModel.find({ mobile: { $not: /^[6-9]\d{9}$/ } }).select('mobile role').lean();
  odd.sort((a, b) => Number(CUSTOMER_ROLES.includes(a.role)) - Number(CUSTOMER_ROLES.includes(b.role)));
  let changed = 0;
  let notAMobile = 0;
  const conflicts: { userId: string; sameNumberAs: string }[] = [];
  for (const user of odd) {
    const mobile = normalizePhone(user.mobile);
    if (!mobile) { notAMobile += 1; continue; }
    const other = await UserModel.findOne({ mobile, _id: { $ne: user._id } }).select('_id').lean();
    if (other) { conflicts.push({ userId: String(user._id), sameNumberAs: String(other._id) }); continue; }
    await UserModel.updateOne({ _id: user._id, mobile: user.mobile }, { $set: { mobile } });
    changed += 1;
  }
  let vendorContacts = 0;
  for (const vendor of await VendorModel.find({ 'contactPersons.mobile': { $regex: /^\D|\D|^\d{11,}$/ } }).select('contactPersons').lean()) {
    for (const [i, person] of vendor.contactPersons.entries()) {
      const mobile = normalizePhone(person.mobile);
      if (!mobile || mobile === person.mobile) continue;
      await VendorModel.updateOne({ _id: vendor._id, [`contactPersons.${i}.mobile`]: person.mobile }, { $set: { [`contactPersons.${i}.mobile`]: mobile } });
      vendorContacts += 1;
    }
  }
  return { changed, vendorContacts, notAMobile, conflicts };
}

/**
 * Employees and vendor technicians whose login still has a customer role (the
 * old form let staff pick any login) couldn't sign in to the Vendor app: they
 * get the right role and keep their bookings. A vendor technician login made
 * in Staff & Team Members gets its place on the company's team.
 */
async function repairPartnerLogins() {
  const problems: { id: string; problem: string }[] = [];
  let employees = 0;
  let technicians = 0;
  let teamEntries = 0;
  const upgrade = async (id: unknown, user: IUser, work: Pick<PartnerLoginInput, 'role' | 'branchId' | 'subBranchId' | 'teamId' | 'vendorId'>) => {
    try {
      await createPartnerLogin({ name: user.name, mobile: user.mobile, email: user.email, account: user, ...work });
      return 1;
    } catch (error) {
      problems.push({ id: String(id), problem: (error as Error).message.slice(0, 200) });
      return 0;
    }
  };
  const text = (value: unknown) => (value ? String(value) : undefined);
  const customers = new Map((await UserModel.find({ role: { $in: CUSTOMER_ROLES }, _id: { $in: [
    ...await EmployeeModel.find({ active: { $ne: false } }).distinct('userId'), ...await VendorTechnicianModel.find({ active: { $ne: false } }).distinct('userId'),
  ] } })).map((u) => [u.id as string, u]));
  for (const e of await EmployeeModel.find({ userId: { $in: [...customers.keys()] }, active: { $ne: false } }).select('userId branchId subBranchId teamId').lean()) {
    employees += await upgrade(e._id, customers.get(String(e.userId))!, { role: 'TECHNICIAN', branchId: text(e.branchId), subBranchId: text(e.subBranchId), teamId: text(e.teamId) });
  }
  for (const t of await VendorTechnicianModel.find({ userId: { $in: [...customers.keys()] }, active: { $ne: false } }).select('userId vendorId').lean()) {
    technicians += await upgrade(t._id, customers.get(String(t.userId))!, { role: 'VENDOR_TECHNICIAN', vendorId: text(t.vendorId) });
  }
  for (const user of await UserModel.find({ role: 'VENDOR_TECHNICIAN' }).select('vendorId').lean()) {
    const entry = await VendorTechnicianModel.findOne({ userId: user._id }).select('vendorId').lean();
    if (!entry && user.vendorId) {
      await VendorTechnicianModel.updateOne({ userId: user._id }, { $setOnInsert: { vendorId: user.vendorId, active: true } }, { upsert: true });
      teamEntries += 1;
    } else if (entry && !user.vendorId) {
      await UserModel.updateOne({ _id: user._id }, { $set: { vendorId: entry.vendorId } });
      teamEntries += 1;
    }
  }
  const withoutRecord = await UserModel.countDocuments({ role: { $in: ['EMPLOYEE', 'TECHNICIAN'] }, status: 'ACTIVE', _id: { $nin: await EmployeeModel.distinct('userId') } });
  return { employees, technicians, teamEntries, fieldLoginsWithoutEmployeeRecord: withoutRecord, problems };
}

/** Business categories of the jobs somebody already did, for people whose skill words say nothing. */
async function categoriesOfPastJobs(match: Record<string, unknown>): Promise<string[]> {
  const services = await ServiceRequestModel.find({ ...match, status: { $in: jobStatusesIn('COMPLETED') } }).distinct('serviceId');
  return [...new Set((await businessCategoriesOfServices(services as Types.ObjectId[])).values())];
}

const saysSomething = (p: PartnerProfile) => !!(p.businessCategories.length || p.skillKeys.length || p.preferredPincodes.length || p.workingDays.length);

/**
 * A first partner profile from what is already known, for people who have
 * none. `confirmedAt` stays empty because it is a guess: automatic assignment
 * waits until somebody has looked at it and pressed Save.
 */
async function backfillProfiles() {
  const filled = { vendors: 0, technicians: 0, employees: 0 };
  let nothingKnown = 0;
  const none = { partnerProfile: { $exists: false } };
  const save = async (update: (profile: PartnerProfile) => Promise<unknown>, profile: PartnerProfile, kind: keyof typeof filled) => {
    if (!saysSomething(profile)) { nothingKnown += 1; return; }
    await update(profile);
    filled[kind] += 1;
  };

  for (const v of await VendorModel.find(none).select('skills serviceAreas servicesOffered').lean()) {
    const profile = await profileAfterOldEdit(undefined, { skills: v.skills ?? [], pinCodes: (v.serviceAreas?.pinCodes ?? []).filter(isPincode) });
    const offered = (await businessCategoriesOfServices(v.servicesOffered ?? [])).values();
    profile.businessCategories = [...new Set([...profile.businessCategories, ...offered])];
    if (!profile.businessCategories.length) profile.businessCategories = await categoriesOfPastJobs({ assigneeType: 'VENDOR', assigneeId: v._id });
    await save((partnerProfile) => VendorModel.updateOne({ _id: v._id, ...none }, { $set: { partnerProfile } }), profile, 'vendors');
  }
  const companies = new Map((await VendorModel.find().select('partnerProfile.businessCategories').lean()).map((v) => [String(v._id), v.partnerProfile?.businessCategories ?? []]));
  for (const t of await VendorTechnicianModel.find(none).select('skills vendorId').lean()) {
    const profile = await profileAfterOldEdit(undefined, { skills: t.skills ?? [] });
    // Someone whose skills we can't read does what their company does.
    if (!profile.businessCategories.length) profile.businessCategories = companies.get(String(t.vendorId)) ?? [];
    await save((partnerProfile) => VendorTechnicianModel.updateOne({ _id: t._id, ...none }, { $set: { partnerProfile } }), profile, 'technicians');
  }
  for (const e of await EmployeeModel.find(none).select('skills availability').lean()) {
    const profile = await profileAfterOldEdit(undefined, { skills: e.skills ?? [], availability: e.availability ?? [] });
    if (!profile.businessCategories.length) profile.businessCategories = await categoriesOfPastJobs({ assigneeType: 'EMPLOYEE', assigneeId: e._id });
    await save((partnerProfile) => EmployeeModel.updateOne({ _id: e._id, ...none }, { $set: { partnerProfile } }), profile, 'employees');
  }
  return { ...filled, nothingKnown };
}

/** PANs of older applications were saved as plain text. */
async function sealApplicationPans() {
  let sealed = 0;
  for (const signup of await VendorSignupModel.find({ pan: { $type: 'string', $ne: '' } }).select('pan').lean()) {
    const { panMasked, panSealed } = identityChange({ panNumber: signup.pan }).fields;
    if (!panSealed) continue;
    await VendorSignupModel.updateOne({ _id: signup._id }, { $set: { 'identity.panMasked': panMasked, 'identity.panSealed': panSealed }, $unset: { pan: 1 } });
    sealed += 1;
  }
  return { sealed };
}

export const partnerMigrations: Migration[] = [
  { id: '2026-12-31-business-categories', description: 'Creates the business categories partners are approved for', up: createBusinessCategories },
  { id: '2026-12-31-service-category-links', description: 'Links every service category to a business category', up: linkServiceCategories },
  { id: '2026-12-31-starter-skills', description: 'First list of the Skill Master', up: createStarterSkills },
  { id: '2026-12-31-ten-digit-mobiles', description: 'Saves every mobile number as 10 digits, so people are found at sign-in', up: normaliseMobiles },
  { id: '2026-12-31-partner-logins', description: 'Gives employees and vendor technicians a login that opens the Vendor app', up: repairPartnerLogins },
  { id: '2026-12-31-partner-profiles', description: 'First partner profiles from skills, services, areas and past jobs', up: backfillProfiles },
  { id: '2026-12-31-application-pans', description: 'Encrypts the PAN of older partner applications', up: sealApplicationPans },
];
