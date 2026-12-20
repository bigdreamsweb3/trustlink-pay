pragma circom 2.1.8;

include "hidden_head_tin_debit_v1/primitives.circom";
include "circomlib/circuits/eddsaposeidon.circom";

// The image of multiplication by eight on Baby Jubjub is the prime-order
// subgroup. Prove that each committed key is in that image and non-identity.
template ChannelSpendKey() {
    signal input key[2];
    signal input preimage[2];

    component onCurve = BabyCheck();
    onCurve.x <== preimage[0];
    onCurve.y <== preimage[1];

    component doubles[3];
    for (var i = 0; i < 3; i++) {
        doubles[i] = BabyDbl();
        if (i == 0) {
            doubles[i].x <== preimage[0];
            doubles[i].y <== preimage[1];
        } else {
            doubles[i].x <== doubles[i - 1].xout;
            doubles[i].y <== doubles[i - 1].yout;
        }
    }
    key[0] === doubles[2].xout;
    key[1] === doubles[2].yout;
    component nonIdentity = IsZero();
    nonIdentity.in <== key[0];
    nonIdentity.out === 0;
}

template ChannelBalanceUpdate(depth) {
    signal input scope;
    signal input asset;
    signal input position;
    signal input key[2];
    signal input balances[2];
    signal input nonces[2];
    signal input blindings[2];
    signal input siblings[depth];
    signal output roots[2];

    component index = Num2Bits(depth);
    index.in <== position;

    var LEAF_DOMAIN = 31549883271905027828955146129778586324190790181410353; // TSN_PC_BALANCE_LEAF_V1
    component leaves[2];
    component paths[2];
    for (var state = 0; state < 2; state++) {
        leaves[state] = Poseidon(8);
        leaves[state].inputs <== [LEAF_DOMAIN, scope, asset, key[0], key[1],
                                  balances[state], nonces[state], blindings[state]];
        paths[state] = TinDebitPathBits(depth);
        paths[state].leaf <== leaves[state].out;
        paths[state].bits <== index.out;
        paths[state].siblings <== siblings;
        roots[state] <== paths[state].root;
    }
}

template ChannelTransfer(depth) {
    signal input scope;
    signal input asset;
    signal input sequence;
    signal input previousRoot;
    signal input positions[2];
    signal input keys[2][2];
    signal input keyPreimages[2][2];
    signal input balancesBefore[2];
    signal input balancesAfter[2];
    signal input spendNonces[2];
    signal input beforeBlindings[2];
    signal input afterBlindings[2];
    signal input siblings[2][depth];
    signal input amount;
    signal input salt;
    signal input memoDigest[2];
    signal input signature[3];
    signal output nextRoot;
    signal output receipt;

    component distinctAccounts = IsEqual();
    distinctAccounts.in <== positions;
    distinctAccounts.out === 0;

    component amountRange = Num2Bits(64);
    amountRange.in <== amount;
    component nonzeroAmount = IsZero();
    nonzeroAmount.in <== amount;
    nonzeroAmount.out === 0;
    component nonzeroSalt = IsZero();
    nonzeroSalt.in <== salt;
    nonzeroSalt.out === 0;

    // Bounded integers make the conservation equations exact over u64 values.
    balancesBefore[0] === balancesAfter[0] + amount;
    balancesAfter[1] === balancesBefore[1] + amount;
    signal nextSenderNonce <== spendNonces[0] + 1;
    component incrementRange = Num2Bits(64);
    incrementRange.in <== nextSenderNonce;

    component keyChecks[2];
    component priorBalanceRange[2];
    component nextBalanceRange[2];
    component nonceRange[2];
    component blindingChecks[2][3];
    component updates[2];
    component memoLimbRange[2];
    for (var leg = 0; leg < 2; leg++) {
        keyChecks[leg] = ChannelSpendKey();
        keyChecks[leg].key <== keys[leg];
        keyChecks[leg].preimage <== keyPreimages[leg];

        priorBalanceRange[leg] = Num2Bits(64);
        priorBalanceRange[leg].in <== balancesBefore[leg];
        nextBalanceRange[leg] = Num2Bits(64);
        nextBalanceRange[leg].in <== balancesAfter[leg];
        nonceRange[leg] = Num2Bits(64);
        nonceRange[leg].in <== spendNonces[leg];
        memoLimbRange[leg] = Num2Bits(128);
        memoLimbRange[leg].in <== memoDigest[leg];

        blindingChecks[leg][0] = IsZero();
        blindingChecks[leg][0].in <== beforeBlindings[leg];
        blindingChecks[leg][0].out === 0;
        blindingChecks[leg][1] = IsZero();
        blindingChecks[leg][1].in <== afterBlindings[leg];
        blindingChecks[leg][1].out === 0;
        blindingChecks[leg][2] = IsZero();
        blindingChecks[leg][2].in <== afterBlindings[leg] - beforeBlindings[leg];
        blindingChecks[leg][2].out === 0;

        updates[leg] = ChannelBalanceUpdate(depth);
        updates[leg].scope <== scope;
        updates[leg].asset <== asset;
        updates[leg].position <== positions[leg];
        updates[leg].key <== keys[leg];
        updates[leg].balances <== [balancesBefore[leg], balancesAfter[leg]];
        updates[leg].nonces <== [spendNonces[leg], spendNonces[leg] + (1 - leg)];
        updates[leg].blindings <== [beforeBlindings[leg], afterBlindings[leg]];
        updates[leg].siblings <== siblings[leg];
    }
    previousRoot === updates[0].roots[0];
    updates[0].roots[1] === updates[1].roots[0];
    nextRoot <== updates[1].roots[1];

    var INTENT_DOMAIN = 529319206427537384946182934033755012211424881428824663742001; // TSN_PC_TRANSFER_INTENT_V1
    component intent = Poseidon(12);
    intent.inputs <== [INTENT_DOMAIN, scope, asset, positions[0], positions[1],
                       keys[1][0], keys[1][1], amount, spendNonces[0],
                       memoDigest[0], memoDigest[1], salt];

    component signaturePoint = BabyCheck();
    signaturePoint.x <== signature[0];
    signaturePoint.y <== signature[1];
    component approval = EdDSAPoseidonVerifier();
    approval.enabled <== 1;
    approval.Ax <== keys[0][0];
    approval.Ay <== keys[0][1];
    approval.R8x <== signature[0];
    approval.R8y <== signature[1];
    approval.S <== signature[2];
    approval.M <== intent.out;

    var RECEIPT_DOMAIN = 135505716845449570546222831112641283126167103698443663772177969; // TSN_PC_TRANSFER_RECEIPT_V1
    component receiptHash = Poseidon(7);
    receiptHash.inputs <== [RECEIPT_DOMAIN, scope, asset, sequence, intent.out,
                            memoDigest[0], memoDigest[1]];
    receipt <== receiptHash.out;
}

template PrivateChannelTransferBatch(depth) {
    signal input scope;
    signal input asset;
    signal input previousRoot;
    signal input nextRoot;
    signal input firstSequence;
    signal input receiptDigest;

    signal input positions[2][2];
    signal input keys[2][2][2];
    signal input keyPreimages[2][2][2];
    signal input balancesBefore[2][2];
    signal input balancesAfter[2][2];
    signal input spendNonces[2][2];
    signal input beforeBlindings[2][2];
    signal input afterBlindings[2][2];
    signal input siblings[2][2][depth];
    signal input amounts[2];
    signal input salts[2];
    signal input memoDigests[2][2];
    signal input signatures[2][3];

    component assetRange = Num2Bits(32);
    assetRange.in <== asset;
    component nonzeroAsset = IsZero();
    nonzeroAsset.in <== asset;
    nonzeroAsset.out === 0;
    component nonzeroScope = IsZero();
    nonzeroScope.in <== scope;
    nonzeroScope.out === 0;

    var BATCH_DOMAIN = 2067653150107567909946027086069355516450370380739693729329; // TSN_PC_TRANSFER_BATCH_V1
    component transcript = Poseidon(6);
    transcript.inputs[0] <== BATCH_DOMAIN;
    transcript.inputs[1] <== scope;
    transcript.inputs[2] <== asset;
    transcript.inputs[3] <== firstSequence;

    signal roots[3];
    roots[0] <== previousRoot;
    component sequenceRange[2];
    component transfers[2];
    for (var i = 0; i < 2; i++) {
        sequenceRange[i] = Num2Bits(64);
        sequenceRange[i].in <== firstSequence + i;

        transfers[i] = ChannelTransfer(depth);
        transfers[i].scope <== scope;
        transfers[i].asset <== asset;
        transfers[i].sequence <== firstSequence + i;
        transfers[i].previousRoot <== roots[i];
        transfers[i].positions <== positions[i];
        transfers[i].keys <== keys[i];
        transfers[i].keyPreimages <== keyPreimages[i];
        transfers[i].balancesBefore <== balancesBefore[i];
        transfers[i].balancesAfter <== balancesAfter[i];
        transfers[i].spendNonces <== spendNonces[i];
        transfers[i].beforeBlindings <== beforeBlindings[i];
        transfers[i].afterBlindings <== afterBlindings[i];
        transfers[i].siblings <== siblings[i];
        transfers[i].amount <== amounts[i];
        transfers[i].salt <== salts[i];
        transfers[i].memoDigest <== memoDigests[i];
        transfers[i].signature <== signatures[i];

        roots[i + 1] <== transfers[i].nextRoot;
        transcript.inputs[4 + i] <== transfers[i].receipt;
    }
    nextRoot === roots[2];
    receiptDigest === transcript.out;
}
