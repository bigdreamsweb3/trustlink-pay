pragma circom 2.1.8;

include "checkpoint_operations.circom";

template PrivateChannelCheckpoint(privateLevels, fundingDepth) {
    signal input scope;
    signal input asset;
    signal input previousRoot;
    signal input nextRoot;
    signal input firstSequence;
    signal input receiptDigest;
    signal input fundingRoot;
    signal input fundingCount;
    signal input withdrawalAmount;
    signal input destinationHigh;
    signal input destinationLow;

    signal input previousBalanceRoot;
    signal input previousSpentRoot;
    signal input actions[2];
    signal input amounts[2];
    signal input positions[2][2];
    signal input keys[2][2][2];
    signal input recipientKeyPreimages[2][2];
    signal input balances[2][2];
    signal input nonces[2][2];
    signal input blindings[2][2][2];
    signal input siblings[2][2][privateLevels][3];
    signal input recipientNew[2];
    signal input memoDigests[2][2];
    signal input salts[2];
    signal input signatures[2][3];
    signal input fundingSecrets[2];
    signal input fundingIndices[2];
    signal input fundingSiblings[2][fundingDepth];
    signal input spentSiblings[2][privateLevels][3];

    component assetRange = Num2Bits(32);
    assetRange.in <== asset;
    component assetIsZero = IsZero();
    assetIsZero.in <== asset;
    assetIsZero.out === 0;
    component scopeIsZero = IsZero();
    scopeIsZero.in <== scope;
    scopeIsZero.out === 0;

    component firstSequenceRange = Num2Bits(64);
    firstSequenceRange.in <== firstSequence;
    component nextSequenceRange = Num2Bits(64);
    nextSequenceRange.in <== firstSequence + 2;
    component countRange = Num2Bits(fundingDepth + 1);
    countRange.in <== fundingCount;
    component countWithinCapacity = LessEqThan(fundingDepth + 1);
    countWithinCapacity.in <== [fundingCount, 1 << fundingDepth];
    countWithinCapacity.out === 1;

    component withdrawalRange = Num2Bits(64);
    withdrawalRange.in <== withdrawalAmount;
    component destinationHighRange = Num2Bits(128);
    destinationHighRange.in <== destinationHigh;
    component destinationLowRange = Num2Bits(128);
    destinationLowRange.in <== destinationLow;

    signal balanceRoots[3];
    signal spentRoots[3];
    balanceRoots[0] <== previousBalanceRoot;
    spentRoots[0] <== previousSpentRoot;

    var BATCH_DOMAIN = 135505716845449570166240386344928056076849040893905578749810225; // TSN_PC_CHECKPOINT_BATCH_V1
    component batch = Poseidon(6);
    batch.inputs[0] <== BATCH_DOMAIN;
    batch.inputs[1] <== scope;
    batch.inputs[2] <== asset;
    batch.inputs[3] <== firstSequence;
    component slots[2];
    for (var i = 0; i < 2; i++) {
        slots[i] = CheckpointSlot(privateLevels, fundingDepth);
        slots[i].scope <== scope;
        slots[i].asset <== asset;
        slots[i].sequence <== firstSequence + i;
        slots[i].previousBalanceRoot <== balanceRoots[i];
        slots[i].previousSpentRoot <== spentRoots[i];
        slots[i].fundingRoot <== fundingRoot;
        slots[i].fundingCount <== fundingCount;
        slots[i].destination <== [destinationHigh, destinationLow];
        slots[i].action <== actions[i];
        slots[i].amount <== amounts[i];
        slots[i].positions <== positions[i];
        slots[i].keys <== keys[i];
        slots[i].recipientKeyPreimage <== recipientKeyPreimages[i];
        slots[i].balances <== balances[i];
        slots[i].nonces <== nonces[i];
        slots[i].blindings <== blindings[i];
        slots[i].siblings <== siblings[i];
        slots[i].recipientNew <== recipientNew[i];
        slots[i].memoDigest <== memoDigests[i];
        slots[i].salt <== salts[i];
        slots[i].signature <== signatures[i];
        slots[i].fundingSecret <== fundingSecrets[i];
        slots[i].fundingIndex <== fundingIndices[i];
        slots[i].fundingSiblings <== fundingSiblings[i];
        slots[i].spentSiblings <== spentSiblings[i];
        balanceRoots[i + 1] <== slots[i].nextBalanceRoot;
        spentRoots[i + 1] <== slots[i].nextSpentRoot;
        batch.inputs[4 + i] <== slots[i].receipt;
    }

    slots[0].isIdle * slots[1].isIdle === 0;
    slots[0].isBurn * slots[1].isBurn === 0;
    withdrawalAmount === slots[0].burnedAmount + slots[1].burnedAmount;
    component destinationIsZero = IsZero();
    destinationIsZero.in <== destinationHigh + destinationLow;
    destinationIsZero.out === 1 - slots[0].isBurn - slots[1].isBurn;

    var STATE_DOMAIN = 8076770117607687125645734824692032240661883614813705777; // TSN_PC_CUSTODY_STATE_V1
    component predecessor = Poseidon(5);
    predecessor.inputs <== [STATE_DOMAIN, scope, asset, balanceRoots[0], spentRoots[0]];
    component successor = Poseidon(5);
    successor.inputs <== [STATE_DOMAIN, scope, asset, balanceRoots[2], spentRoots[2]];
    previousRoot === predecessor.out;
    nextRoot === successor.out;
    receiptDigest === batch.out;
}

component main {public [scope, asset, previousRoot, nextRoot, firstSequence, receiptDigest,
    fundingRoot, fundingCount, withdrawalAmount, destinationHigh, destinationLow]} = PrivateChannelCheckpoint(16, 32);
