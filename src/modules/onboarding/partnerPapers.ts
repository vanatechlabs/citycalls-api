import { indiaDay } from '../../lib/indiaDate';
import { CheckedPaper, identityView, PaperCheck, PartnerIdentity, Validity, validityOf } from './partnerIdentity';
import type { PartnerCertificate } from './partnerProfile';

// One list of a partner's papers for every screen: the office's pages, KYC
// Review and the Vendor app. It says what is there, what is missing and what
// the office thinks of it.

export type PaperKind = 'PHOTO' | 'AADHAAR' | 'PAN' | 'DRIVING_LICENCE' | 'GST' | 'BANK' | 'CERTIFICATE';
/** ADDED: there, and nobody has to check it (the photo). */
export type PaperState = 'NOT_ADDED' | 'ADDED' | 'PENDING' | 'VERIFIED' | 'REJECTED';

export interface Paper {
  kind: PaperKind;
  /** What a review names: pan, aadhaar, drivingLicence, gst, bank. null = not reviewed here. */
  item: CheckedPaper | 'gst' | 'bank' | null;
  certificateId: string | null;
  name: string | null;
  /** Private file ids, opened through GET /files/:id/content. */
  front: string | null;
  back: string | null;
  twoSided: boolean;
  /** The public photo of an employee or technician. */
  photoUrl: string | null;
  /** Masked, or the last four digits. */
  number: string;
  expiresAt: string | null;
  validity: Validity | null;
  status: PaperState;
  note: string | null;
}

interface PapersOf {
  identity?: PartnerIdentity | null;
  certificates?: PartnerCertificate[];
  /** Employees and technicians. */
  photoUrl?: string | null;
  /** Vendor companies: their checks and the numbers kept outside the identity. */
  vendor?: { kyc?: Partial<Record<string, PaperCheck>> | null; panMasked: string; gst: string; account: string; showBank: boolean };
}

export function papersOf({ identity, certificates = [], photoUrl = null, vendor }: PapersOf): Paper[] {
  const id = identityView(identity);
  const checks: Partial<Record<string, PaperCheck>> = (vendor ? vendor.kyc : identity?.checks) ?? {};
  const paper = (kind: PaperKind, item: Paper['item'], more: Partial<Paper>): Paper => {
    const row = { kind, item, certificateId: null, name: null, front: null, back: null, twoSided: false, photoUrl: null, number: '', expiresAt: null, validity: null, note: null, ...more };
    const there = !!(row.front || row.back || row.number || row.photoUrl);
    const check = item ? checks[item] : undefined;
    return { ...row, status: more.status ?? (!there ? 'NOT_ADDED' : !item ? 'ADDED' : check?.status ?? 'PENDING'), note: more.note ?? (there ? check?.note ?? null : null) };
  };
  const licence = id.drivingLicence;
  return [
    paper('PHOTO', null, { front: id.photoFileId, photoUrl }),
    paper('AADHAAR', 'aadhaar', { front: id.aadhaarFileId, back: id.aadhaarBackFileId, twoSided: true, number: id.aadhaarLast4 }),
    paper('PAN', 'pan', { front: id.panFileId, number: vendor ? vendor.panMasked : id.panMasked }),
    paper('DRIVING_LICENCE', 'drivingLicence', {
      twoSided: true, front: licence?.fileId ?? null, back: licence?.backFileId ?? null, number: licence?.numberMasked ?? '', expiresAt: licence?.expiresAt ?? null, validity: licence?.status ?? null,
    }),
    ...(vendor ? [paper('GST', 'gst', { front: id.gstFileId, number: vendor.gst })] : []),
    ...(vendor?.showBank ? [paper('BANK', 'bank', { front: id.bankFileId, number: vendor.account })] : []),
    ...certificates.map((c) => {
      const lastDay = c.expiresAt ? indiaDay(new Date(c.expiresAt)) : null;
      return paper('CERTIFICATE', null, {
        certificateId: c._id ? String(c._id) : null, name: c.name, front: c.fileId ? String(c.fileId) : null,
        expiresAt: lastDay, validity: lastDay ? validityOf(lastDay) : null, status: c.status, note: c.note ?? null,
      });
    }),
  ];
}

/** Replaced pictures, newest first, for the office. */
export const replacedPapers = (identity?: PartnerIdentity | null) =>
  [...(identity?.replaced ?? [])].reverse().map((r) => ({ paper: r.paper, side: r.side, fileId: String(r.fileId), at: r.at }));

/** Something the partner sent that nobody looked at yet, or that was turned down. */
export const papersWaiting = (papers: Paper[]): number => papers.filter((p) => p.item && (p.status === 'PENDING' || p.status === 'REJECTED')).length;
