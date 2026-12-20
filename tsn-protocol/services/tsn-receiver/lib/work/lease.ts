/** Authored work component; transaction boundaries, errors and return values retain the baseline contract. */
import type { ReceiverWork, WorkKind, WorkStatus } from "../work-contract";
import type { WorkDependencies } from "./dependencies";
import { reclaimExpiredWorkLease } from "./reclaim-expired-work-lease";
import { compareAccountingPriority } from "./compare-accounting-priority";
import { claimWorkTransaction } from "./claim-work-transaction";
import { workWithStatus } from "./workWithStatus";
import { matchesFundingLeasePhase } from "./matches-funding-lease-phase";
export async function lease(dependencies: Pick<WorkDependencies, "db" | "hasResolvedNonExecution" | "isSupportedWorkKind" | "randomInt" | "workCollection">, status: "RECEIVED" | "VERIFIED", next: "NODE_VERIFYING" | "CRANKER_LEASED", owner: string, supportedKinds?: WorkKind[], fundingPhase?: "SIGNED_PERMIT") {
    if (fundingPhase !== undefined && next !== "NODE_VERIFYING") throw new Error("INVALID_NODE_FUNDING_FILTER");
    // Read both states together for the owner-signed funding lane. Each paged
    // query can otherwise scan the same D1 records again before claiming.
    const signedFundingLane = supportedKinds?.length === 1 && supportedKinds[0] === "AUTHORIZED_FUNDING"
        && (next === "CRANKER_LEASED" || fundingPhase === "SIGNED_PERMIT");
    const fundingWork = signedFundingLane
        ? await workWithStatus(dependencies, [status, next], "AUTHORIZED_FUNDING")
        : null;
    // Requeue abandoned leases before selecting fresh work. This prevents a
    // Node authorization failure or Cranker crash from permanently stranding
    // settlement work in an intermediate state.
    const stale = fundingWork
        ? fundingWork.docs.filter(candidate => candidate.get("status") === next)
        : (await workWithStatus(dependencies, next)).docs;
    let reclaimed = false;
    for (const candidate of stale) {
        const data = candidate.data() as ReceiverWork;
        if (!matchesFundingLeasePhase(data, fundingPhase))
            continue;
        if (!dependencies.isSupportedWorkKind(data.kind))
            continue;
        const leaseValue = next === "NODE_VERIFYING" ? data.nodeLease : data.crankerLease;
        if (!leaseValue || Date.parse(leaseValue.expiresAt) > Date.now())
            continue;
        if (await dependencies.db.runTransaction(reclaimExpiredWorkLease.bind(null, dependencies, candidate, next, fundingPhase)))
            reclaimed = true;
    }
    // Re-read after a recovery so the reclaimed work can be selected now.
    const candidates = fundingWork && !reclaimed
        ? fundingWork.docs.filter(candidate => candidate.get("status") === status)
        : (await workWithStatus(dependencies, status, signedFundingLane ? "AUTHORIZED_FUNDING" : undefined)).docs;
    // Shared groups do not expose funding arrival order as settlement order.
    for (let i = candidates.length - 1; i > 0; i--) {
        const j = dependencies.randomInt(i + 1);
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    // Accounting frees dependent credits before selecting them.
    candidates.sort(compareAccountingPriority);
    for (const candidate of candidates) {
        if (!matchesFundingLeasePhase(candidate.data() as ReceiverWork, fundingPhase))
            continue;
        if (!dependencies.isSupportedWorkKind(candidate.get("kind")))
            continue;
        if (supportedKinds?.length && !supportedKinds.includes(candidate.get("kind") as WorkKind))
            continue;
        if (Date.parse(String(candidate.get("deferredUntil") ?? "")) > Date.now())
            continue;
        const leased = await dependencies.db.runTransaction(claimWorkTransaction.bind(null, dependencies, candidate, status, next, owner, fundingPhase));
        if (leased)
            return leased;
    }
    return null;
}
