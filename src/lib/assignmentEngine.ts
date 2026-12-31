import type { AssigneeType } from '../modules/service-requests/serviceRequests.model';
import { rankCandidates, validId } from '../modules/dispatch/candidates';
import { isEligible } from '../modules/dispatch/eligibility';

export interface AssignmentCandidate {
  assigneeType: AssigneeType;
  assigneeId: string;
  name: string;
  score: number;
  scoreBreakdown: { skillMatch: boolean; coverageMatch: boolean; activeWorkload: number };
}

/**
 * GET /service-requests/:id/assignment-candidates, in the shape older screens
 * read. Who is on the list and in what order is decided by the one engine in
 * modules/dispatch; new screens use /recommendations, which also says why.
 */
export async function rankAssignmentCandidates(serviceRequestId: string): Promise<AssignmentCandidate[]> {
  if (!validId(serviceRequestId)) return [];
  const { candidates } = await rankCandidates(serviceRequestId);
  return candidates.filter(isEligible).map((c) => ({
    assigneeType: c.assigneeType,
    assigneeId: c.assigneeId,
    name: c.name,
    score: c.score,
    scoreBreakdown: { skillMatch: c.missingSkills.length === 0, coverageMatch: c.serviceArea.matches, activeWorkload: c.workload.openJobs },
  }));
}
