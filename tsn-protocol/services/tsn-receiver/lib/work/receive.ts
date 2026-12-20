/** Authored work component; transaction boundaries, errors and return values retain the baseline contract. */
import type { ReceiverWork, WorkKind, WorkStatus } from "../work-contract";
import type { WorkDependencies } from "./dependencies";
import { assertTinDebitIngress } from "../contracts/validation/assert-tin-debit-ingress";
import { persistReceivedWork } from "./persist-received-work";
import { redactedPaymentPayload } from "./redactedPaymentPayload";
export async function receive(dependencies: Pick<WorkDependencies, "assertAuthorizedFundingIngress" | "assertExternalWorkKind" | "createReceivedWork" | "db" | "encryptPayloadForNode" | "payloadCommitment" | "wakeTsnNode" | "workCollection">, input: {
    id?: string;
    kind: WorkKind;
    payload: Record<string, unknown>;
}) {
    dependencies.assertExternalWorkKind(input.kind);
    const fundingPermit = input.kind === "AUTHORIZED_FUNDING"
        ? dependencies.assertAuthorizedFundingIngress(input.payload)
        : null;
    if (input.kind === "AUTHORIZED_FUNDING" && input.id && input.id !== input.payload.paymentId) throw new Error("FUNDING_WORK_ID_MISMATCH");
    if (input.kind === "TIN_DEBIT") {
        assertTinDebitIngress(input.payload);
        if (input.id && input.id !== input.payload.paymentId) throw new Error("TIN_DEBIT_WORK_ID_MISMATCH");
    }
    const durablePayload = input.kind === "TIN_DEBIT"
        ? { paymentId: String(input.payload.paymentId), nodeEncryptedPayload: dependencies.encryptPayloadForNode(input.payload) }
        : input.kind === "AUTHORIZED_FUNDING"
        ? {
            paymentId: String(input.payload.paymentId), recipientHash: String(input.payload.recipientHash),
            nodeEncryptedPayload: dependencies.encryptPayloadForNode(input.payload),
        }
        : input.payload;
    const work: ReceiverWork = dependencies.createReceivedWork({ ...input, ...(["AUTHORIZED_FUNDING", "TIN_DEBIT"].includes(input.kind) ? { id: String(input.payload.paymentId) } : {}), payload: durablePayload, payloadCommitment: dependencies.payloadCommitment(input.payload) });
    if (input.kind === "AUTHORIZED_FUNDING" && fundingPermit) {
        work.fundingPhase = "SIGNED_PERMIT";
        work.fundingPermit = { digest: fundingPermit.digest, commitment: dependencies.payloadCommitment(input.payload.senderFundingDepositPermit) };
    }
    const ref = dependencies.workCollection.doc(work.id);
    const permitRef = fundingPermit ? dependencies.db.collection("tsn_funding_permit_bindings").doc(fundingPermit.digest) : undefined;
    const result = await dependencies.db.runTransaction(persistReceivedWork.bind(null, dependencies, ref, work, permitRef));
    // Notify only after the Firestore transaction is durable. The notification
    // contains no payload; the Node re-reads work through its authenticated API.
    if (result.created) {
        await dependencies.wakeTsnNode(input.kind);
    }
    return result.work;
}
