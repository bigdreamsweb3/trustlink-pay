pragma circom 2.1.8;
include "hidden_head_tin_debit_v1/primitives.circom";

template HiddenHeadTinExitV1() {
    signal input oldGlobalRoot;
    signal input newGlobalRoot;
    signal input tipRouteRoot;
    signal input rootSequence;
    signal input deploymentCommitment;
    signal input assetId;
    signal input validAfterSlot;
    signal input expiresAtSlot;
    signal input publicAmount;
    signal input destinationCommitment;
    signal input amountCommitment;
    signal input authorizationCommitment;
    signal input actionCommitment;
    signal input nullifier;
    signal input memoCommitment;
    signal input successorPortfolioRoot;
    signal input successorBalanceX;
    signal input successorBalanceY;
    signal input encryptedBlindingDelta;
    signal input deltaEphemeralPublicX;
    signal input deltaEphemeralPublicY;

    signal input amountBlinding;
    signal input nonce;
    signal input lookup;
    signal input routeKey;
    signal input policy;
    signal input scanX;
    signal input scanY;
    signal input routeIndex;
    signal input routeSiblings[32];
    signal input sequence;
    signal input priorMemo;
    signal input priorAction;
    signal input priorPortfolio;
    signal input firstToken;
    signal input portfolioSiblings[32];
    signal input priorBalanceX;
    signal input priorBalanceY;
    signal input oldBalance;
    signal input oldBlinding;
    signal input newBalance;
    signal input newBlinding;
    signal input blindingDelta;
    signal input blindingCarry;
    signal input deltaEphemeralScalar;
    signal input sharedXReduction;
    signal input sharedXCarry;
    signal input encryptedDeltaCarry;
    signal input accountSiblings[128];
    signal input nullifierSiblings[128];

    component assetRange = Num2Bits(32);
    assetRange.in <== assetId;
    component amountRange = Num2Bits(64);
    amountRange.in <== publicAmount;
    component startRange = Num2Bits(64);
    startRange.in <== validAfterSlot;
    component endRange = Num2Bits(64);
    endRange.in <== expiresAtSlot;
    component interval = LessEqThan(64);
    interval.in[0] <== validAfterSlot;
    interval.in[1] <== expiresAtSlot;
    interval.out === 1;
    component rootSequenceRange = Num2Bits(64);
    rootSequenceRange.in <== rootSequence;
    component nextRootSequenceRange = Num2Bits(64);
    nextRootSequenceRange.in <== rootSequence + 1;

    component nonzero[8];
    nonzero[0] = IsZero(); nonzero[0].in <== assetId;
    nonzero[1] = IsZero(); nonzero[1].in <== publicAmount;
    nonzero[2] = IsZero(); nonzero[2].in <== amountBlinding;
    nonzero[3] = IsZero(); nonzero[3].in <== nonce;
    nonzero[4] = IsZero(); nonzero[4].in <== deploymentCommitment;
    nonzero[5] = IsZero(); nonzero[5].in <== destinationCommitment;
    nonzero[6] = IsZero(); nonzero[6].in <== nullifier;
    nonzero[7] = IsZero(); nonzero[7].in <== memoCommitment;
    for (var i = 0; i < 8; i++) nonzero[i].out === 0;

    component spend = Poseidon(3);
    // TSN_GPRU_TIN_EXIT_NULLIFIER_V1, interpreted as a big-endian integer.
    spend.inputs[0] <== 581992622257861033179101118852480091713861704813872550826512527759726129;
    spend.inputs[1] <== routeKey;
    spend.inputs[2] <== nonce;
    spend.out === nullifier;

    component value = Poseidon(5);
    // TSN_TIN_EXIT_AMOUNT_V1.
    value.inputs[0] <== 31549883272255496220666476160716586553074552330475057;
    value.inputs[1] <== assetId;
    value.inputs[2] <== publicAmount;
    value.inputs[3] <== amountBlinding;
    value.inputs[4] <== nullifier;
    value.out === amountCommitment;

    component context = Poseidon(5);
    // TSN_TIN_EXIT_CONTEXT_V1.
    context.inputs[0] <== 8076770117697407032490617897143455639141190335687775793;
    context.inputs[1] <== deploymentCommitment;
    context.inputs[2] <== assetId;
    context.inputs[3] <== validAfterSlot;
    context.inputs[4] <== expiresAtSlot;
    component nonceContext = Poseidon(2);
    nonceContext.inputs[0] <== context.out;
    nonceContext.inputs[1] <== nonce;
    component approval = Poseidon(5);
    // TSN_TIN_EXIT_APPROVAL_V1.
    approval.inputs[0] <== 2067653150130536200317598181668722230527624164975530956337;
    approval.inputs[1] <== routeKey;
    approval.inputs[2] <== destinationCommitment;
    approval.inputs[3] <== amountCommitment;
    approval.inputs[4] <== nonceContext.out;
    approval.out === authorizationCommitment;

    component action = Poseidon(5);
    action.inputs[0] <== 3;
    action.inputs[1] <== assetId;
    action.inputs[2] <== amountCommitment;
    action.inputs[3] <== authorizationCommitment;
    action.inputs[4] <== nullifier;
    action.out === actionCommitment;

    component sender = TinDebitLeg(-1);
    sender.lookup <== lookup;
    sender.routeKey <== routeKey;
    sender.policy <== policy;
    sender.scanX <== scanX;
    sender.scanY <== scanY;
    sender.routeIndex <== routeIndex;
    sender.tipRoot <== tipRouteRoot;
    sender.sequence <== sequence;
    sender.priorMemo <== priorMemo;
    sender.priorAction <== priorAction;
    sender.priorPortfolio <== priorPortfolio;
    sender.firstToken <== firstToken;
    for (var i = 0; i < 32; i++) {
        sender.routeSiblings[i] <== routeSiblings[i];
        sender.portfolioSiblings[i] <== portfolioSiblings[i];
    }
    sender.asset <== assetId;
    sender.amount <== publicAmount;
    sender.priorX <== priorBalanceX;
    sender.priorY <== priorBalanceY;
    sender.oldBalance <== oldBalance;
    sender.oldBlinding <== oldBlinding;
    sender.newBalance <== newBalance;
    sender.newBlinding <== newBlinding;
    sender.blindingDelta <== blindingDelta;
    sender.blindingCarry <== blindingCarry;
    sender.nextMemo <== memoCommitment;
    sender.action <== actionCommitment;
    sender.nextPortfolio <== successorPortfolioRoot;
    sender.nextX <== successorBalanceX;
    sender.nextY <== successorBalanceY;

    component cipher = TinDebitDeltaCipher();
    cipher.scanX <== scanX;
    cipher.scanY <== scanY;
    cipher.delta <== blindingDelta;
    cipher.ephemeralScalar <== deltaEphemeralScalar;
    cipher.sharedXReduction <== sharedXReduction;
    cipher.sharedXCarry <== sharedXCarry;
    cipher.encryptedDeltaCarry <== encryptedDeltaCarry;
    cipher.ciphertext <== encryptedBlindingDelta;
    cipher.ephemeralX <== deltaEphemeralPublicX;
    cipher.ephemeralY <== deltaEphemeralPublicY;

    component headPath = TinDebitPathPair(128);
    headPath.leaf[0] <== sender.oldLeaf;
    headPath.leaf[1] <== sender.newLeaf;
    headPath.key <== routeKey;
    component nullifierKey = Poseidon(1);
    nullifierKey.inputs[0] <== nullifier;
    component spends = TinDebitPathPair(128);
    spends.leaf[0] <== 0;
    spends.leaf[1] <== nullifierKey.out;
    spends.key <== nullifierKey.out;
    for (var i = 0; i < 128; i++) {
        headPath.siblings[i] <== accountSiblings[i];
        spends.siblings[i] <== nullifierSiblings[i];
    }
    component oldRoot = Poseidon(2);
    oldRoot.inputs[0] <== headPath.root[0];
    oldRoot.inputs[1] <== spends.root[0];
    oldRoot.out === oldGlobalRoot;
    component newRoot = Poseidon(2);
    newRoot.inputs[0] <== headPath.root[1];
    newRoot.inputs[1] <== spends.root[1];
    newRoot.out === newGlobalRoot;
    component changedRoot = IsEqual();
    changedRoot.in[0] <== oldGlobalRoot;
    changedRoot.in[1] <== newGlobalRoot;
    changedRoot.out === 0;
}

component main {public [oldGlobalRoot, newGlobalRoot, tipRouteRoot, rootSequence, deploymentCommitment, assetId, validAfterSlot, expiresAtSlot, publicAmount, destinationCommitment, amountCommitment, authorizationCommitment, actionCommitment, nullifier, memoCommitment, successorPortfolioRoot, successorBalanceX, successorBalanceY, encryptedBlindingDelta, deltaEphemeralPublicX, deltaEphemeralPublicY]} = HiddenHeadTinExitV1();
