/** Authored work component; transaction boundaries, errors and return values retain the baseline contract. */
import type { ReceiverWork, WorkKind, WorkStatus } from "../work-contract";
import type { WorkDependencies } from "./dependencies";
export async function retryLeasedFundingRootTransaction(dependencies: Pick<WorkDependencies, "nativeWorkRetryPatch" | "workCollection">, ref: any, params: any, transaction: any) {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists)
        throw new Error("WORK_NOT_FOUND");
    const current = snapshot.data() as ReceiverWork;
    const patch = dependencies.nativeWorkRetryPatch(current, params.expectedVersion, params.owner, params.requestedBy, params.reason ?? "TCAP_FUNDING_ROOT_CHANGED_BEFORE_SETTLEMENT");
    // A new Node lease rebuilds the proof against the current funding root.
    transaction.update(ref, patch);
    return { id: current.id, status: patch.status, stateVersion: patch.stateVersion };
}
