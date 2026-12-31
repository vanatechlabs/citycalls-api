import { ValidationError } from '../../lib/errors';
import { isPincode, lookupPincode } from '../../lib/pincodeAdapter';
import { BranchModel, SubBranchModel } from '../organization/organization.model';
import { PincodeModel, PincodeRecord } from './pincode.model';

export interface AreaCheckResult {
  serviceable: boolean;
  branchId?: string;
  branchName?: string;
  subBranchId?: string;
  subBranchName?: string;
  city?: string;
  state?: string;
  country?: string;
  district?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Pincodes hardly change; one that India Post didn't know may be new. */
const KEEP_MS = { found: 180 * DAY_MS, unknown: 7 * DAY_MS };
/** After a failure nobody waits for the postal service again for a while. */
const PAUSE_MS = 30_000;
let pausedUntil = 0;
const asking = new Map<string, Promise<PincodeRecord | null>>();

/** For tests. */
export function resetPincodePause(): void { pausedUntil = 0; }

async function askPostalService(pincode: string): Promise<PincodeRecord | null> {
  if (Date.now() < pausedUntil) return null;
  const answer = await lookupPincode(pincode);
  if (answer === 'DOWN') {
    pausedUntil = Date.now() + PAUSE_MS;
    return null;
  }
  const record: PincodeRecord = answer === 'UNKNOWN'
    ? { _id: pincode, found: false, localities: [], fetchedAt: new Date() }
    : { _id: pincode, found: true, city: answer.city, district: answer.district, state: answer.state, localities: [...new Set(answer.postOffices)].sort(), fetchedAt: new Date() };
  await PincodeModel.replaceOne({ _id: pincode }, record, { upsert: true });
  return record;
}

/** The saved answer, or a fresh one. An old answer is better than none when the service is down. */
async function placeOf(pincode: string): Promise<{ record: PincodeRecord | null; source: 'POSTAL' | 'CACHE' | 'NONE' }> {
  const saved = await PincodeModel.findById(pincode).lean<PincodeRecord>();
  if (saved && Date.now() - saved.fetchedAt.getTime() < (saved.found ? KEEP_MS.found : KEEP_MS.unknown)) return { record: saved, source: 'CACHE' };
  // Ten people typing the same pincode are one question.
  const question = asking.get(pincode) ?? askPostalService(pincode).finally(() => asking.delete(pincode));
  asking.set(pincode, question);
  const fresh = await question.catch(() => null);
  if (fresh) return { record: fresh, source: 'POSTAL' };
  return saved ? { record: saved, source: 'CACHE' } : { record: null, source: 'NONE' };
}

async function coverageOf(pinCode: string) {
  const subBranch = await SubBranchModel.findOne({ active: true, 'coverage.pinCodes': pinCode }).select('name branchId').lean();
  const branch = await BranchModel.findOne(subBranch ? { _id: subBranch.branchId } : { active: true, 'coverage.pinCodes': pinCode }).select('name coverage.states').lean();
  return subBranch || branch ? { subBranch, branch } : null;
}

export async function checkArea(pinCode: string): Promise<AreaCheckResult> {
  const covered = await coverageOf(pinCode);
  if (covered) {
    const { subBranch, branch } = covered;
    return {
      serviceable: true,
      branchId: branch?._id.toString(),
      branchName: branch?.name,
      ...(subBranch ? { subBranchId: subBranch._id.toString(), subBranchName: subBranch.name } : {}),
      state: branch?.coverage?.states?.[0],
      country: 'India',
    };
  }
  const { record } = isPincode(pinCode) ? await placeOf(pinCode) : { record: null };
  if (!record?.found) return { serviceable: false };
  return { serviceable: false, city: record.city, state: record.state, country: 'India', district: record.district };
}

export interface PincodeInfo {
  pincode: string;
  found: boolean;
  city: string;
  district: string;
  state: string;
  localities: string[];
  serviceable: boolean;
  nearby: { pincode: string; city: string; localities: string[] }[];
  /** NONE: the postal service gave no answer; typing by hand still works. */
  source: 'POSTAL' | 'CACHE' | 'NONE';
}

const NEARBY = 12;

/** Pincodes of the same district we know, and the ones our branches serve next door. */
async function nearbyOf(pincode: string, record: PincodeRecord | null): Promise<PincodeInfo['nearby']> {
  const area = pincode.slice(0, 3);
  const [branches, subBranches, district] = await Promise.all([
    BranchModel.find({ active: true }).distinct('coverage.pinCodes'),
    SubBranchModel.find({ active: true }).distinct('coverage.pinCodes'),
    record?.found ? PincodeModel.find({ state: record.state, district: record.district, found: true }).select('_id').limit(200).lean() : [],
  ]);
  const served = ([...branches, ...subBranches] as string[]).filter((p) => p.startsWith(area) && isPincode(p));
  const close = [...new Set([...served, ...district.map((d) => d._id)])]
    .filter((p) => p !== pincode)
    .sort((a, b) => Math.abs(Number(a) - Number(pincode)) - Math.abs(Number(b) - Number(pincode)))
    .slice(0, NEARBY);
  const known = new Map((await PincodeModel.find({ _id: { $in: close }, found: true }).lean<PincodeRecord[]>()).map((r) => [r._id, r]));
  return close.map((p) => ({ pincode: p, city: known.get(p)?.city ?? '', localities: known.get(p)?.localities ?? [] }));
}

/** For every form with an address. Never fails because of the postal service. */
export async function getPincodeInfo(pincode: string): Promise<PincodeInfo> {
  if (!isPincode(pincode)) throw new ValidationError([{ field: 'pincode', code: 'INVALID_PINCODE', message: 'Enter a 6-digit pincode' }]);
  const [{ record, source }, covered] = await Promise.all([placeOf(pincode), coverageOf(pincode)]);
  return {
    pincode,
    found: !!record?.found,
    city: record?.city ?? '',
    district: record?.district ?? '',
    state: record?.state ?? '',
    localities: record?.localities ?? [],
    serviceable: !!covered,
    nearby: await nearbyOf(pincode, record),
    source,
  };
}
