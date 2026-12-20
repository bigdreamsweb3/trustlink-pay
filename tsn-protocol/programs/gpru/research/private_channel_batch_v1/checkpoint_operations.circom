pragma circom 2.1.8;

include "transfers.circom";

// At each level the witness lists the three other children in ascending order.
// The two paths use the same index digits and siblings.
template CheckpointMapUpdate(levels) {
    signal input leaves[2];
    signal input bits[2 * levels];
    signal input siblings[levels][3];
    signal output roots[2];

    signal nodes[2][levels + 1];
    signal select[levels][4];
    signal middleLeft[levels];
    signal middleRight[levels];
    component parents[2][levels];
    for (var state = 0; state < 2; state++) {
        nodes[state][0] <== leaves[state];
    }
    for (var level = 0; level < levels; level++) {
        var low = bits[2 * level];
        var high = bits[2 * level + 1];
        select[level][3] <== low * high;
        select[level][0] <== 1 - low - high + select[level][3];
        select[level][1] <== low - select[level][3];
        select[level][2] <== high - select[level][3];

        var a = siblings[level][0];
        var b = siblings[level][1];
        var c = siblings[level][2];
        middleLeft[level] <== b + (1 - high) * (a - b);
        middleRight[level] <== b + select[level][3] * (c - b);
        for (var state = 0; state < 2; state++) {
            var node = nodes[state][level];
            parents[state][level] = Poseidon(4);
            parents[state][level].inputs[0] <== a + select[level][0] * (node - a);
            parents[state][level].inputs[1] <== middleLeft[level] + select[level][1] * (node - a);
            parents[state][level].inputs[2] <== middleRight[level] + select[level][2] * (node - b);
            parents[state][level].inputs[3] <== c + select[level][3] * (node - c);
            nodes[state][level + 1] <== parents[state][level].out;
        }
    }
    for (var state = 0; state < 2; state++) {
        roots[state] <== nodes[state][levels];
    }
}

template CheckpointBalanceLeg(levels, allowInsert) {
    signal input enabled;
    signal input isNew;
    signal input scope;
    signal input asset;
    signal input previousRoot;
    signal input position;
    signal input key[2];
    signal input keyPreimage[2];
    signal input balances[2];
    signal input nonce;
    signal input blindings[2];
    signal input siblings[levels][3];
    signal output nextRoot;

    if (allowInsert == 1) {
        isNew * (isNew - 1) === 0;
        isNew * (1 - enabled) === 0;
        isNew * balances[0] === 0;
        isNew * nonce === 0;
        isNew * blindings[0] === 0;

        // The fixed Baby Jubjub generator and its 8× multiple satisfy the
        // key gadget when this slot has no first insertion.
        var generator[2] = [
            995203441582195749578291179787384436505546430278305826713579947235728471134,
            5472060717959818805561601436314318772137091100104008585924551046643952123905
        ];
        var base8[2] = [
            5299619240641551281634865583518297030282874472190772894086521144482721001553,
            16950150798460657717958625567821834550301663161624707787222815936182638968203
        ];
        component keyCheck = ChannelSpendKey();
        for (var limb = 0; limb < 2; limb++) {
            keyCheck.key[limb] <== base8[limb] + isNew * (key[limb] - base8[limb]);
            keyCheck.preimage[limb] <== generator[limb] + isNew * (keyPreimage[limb] - generator[limb]);
        }
    } else {
        isNew === 0;
    }

    // The accepted predecessor authenticates the occupied key and old ranges.
    // Ordinary updates preserve the key. A debit increments the old nonce.
    signal nextNonce <== nonce + (1 - allowInsert) * enabled;
    component nextBalanceRange = Num2Bits(64);
    nextBalanceRange.in <== balances[1];
    component nextNonceRange = Num2Bits(64);
    nextNonceRange.in <== nextNonce;
    component nextBlindIsZero = IsZero();
    nextBlindIsZero.in <== blindings[1];
    enabled * nextBlindIsZero.out === 0;
    component sameBlinding = IsZero();
    sameBlinding.in <== blindings[1] - blindings[0];
    enabled * sameBlinding.out === 0;

    component positionBits = Num2Bits(2 * levels);
    positionBits.in <== position;
    var BALANCE_DOMAIN = 31549883271905027828955146129778586324190790181410353; // TSN_PC_BALANCE_LEAF_V1
    component leaves[2];
    for (var state = 0; state < 2; state++) {
        leaves[state] = Poseidon(8);
        leaves[state].inputs <== [BALANCE_DOMAIN, scope, asset, key[0], key[1],
                                 balances[state], nonce + state * (nextNonce - nonce), blindings[state]];
    }
    component oldLeafIsZero = IsZero();
    oldLeafIsZero.in <== leaves[0].out;
    (enabled - isNew) * oldLeafIsZero.out === 0;
    component nextLeafIsZero = IsZero();
    nextLeafIsZero.in <== leaves[1].out;
    enabled * nextLeafIsZero.out === 0;

    component path = CheckpointMapUpdate(levels);
    path.leaves <== [(1 - isNew) * leaves[0].out, leaves[1].out];
    path.bits <== positionBits.out;
    path.siblings <== siblings;
    enabled * (path.roots[0] - previousRoot) === 0;
    nextRoot <== previousRoot + enabled * (path.roots[1] - previousRoot);
}

template CheckpointFunding(privateLevels, fundingDepth) {
    signal input isMint;
    signal input scope;
    signal input asset;
    signal input recipientPosition;
    signal input recipientKey[2];
    signal input amount;
    signal input memoDigest[2];
    signal input salt;
    signal input fundingRoot;
    signal input fundingCount;
    signal input fundingSecret;
    signal input fundingIndex;
    signal input fundingSiblings[fundingDepth];
    signal input previousSpentRoot;
    signal input spentSiblings[privateLevels][3];
    signal output nextSpentRoot;

    var FUND_DOMAIN = 529319206427537383461876509159875219050191567139683054868017; // TSN_PC_CHECKPOINT_FUND_V1
    var NOTE_DOMAIN = 1880519585075378862971854540099064911735248433; // TSN_FUNDING_NOTE_V1
    var LEAF_DOMAIN = 7345779629200698683464734587914033020491313; // TSN_FUNDED_LEAF_V1
    component fundingBinding = Poseidon(10);
    fundingBinding.inputs <== [FUND_DOMAIN, scope, asset, recipientPosition, recipientKey[0],
        recipientKey[1], amount, memoDigest[0], memoDigest[1], salt];
    component note = Poseidon(3);
    note.inputs <== [NOTE_DOMAIN, fundingSecret, fundingBinding.out];
    component secretIsZero = IsZero();
    secretIsZero.in <== fundingSecret;
    component noteIsZero = IsZero();
    noteIsZero.in <== note.out;
    isMint * secretIsZero.out === 0;
    isMint * noteIsZero.out === 0;

    component fundedLeaf = Poseidon(4);
    fundedLeaf.inputs <== [LEAF_DOMAIN, note.out, asset, amount];
    component indexBits = Num2Bits(fundingDepth);
    indexBits.in <== fundingIndex;
    component withinPrefix = LessThan(fundingDepth + 1);
    withinPrefix.in <== [fundingIndex, fundingCount];
    isMint * (1 - withinPrefix.out) === 0;

    component membership = TinDebitPathBits(fundingDepth);
    membership.leaf <== fundedLeaf.out;
    membership.bits <== indexBits.out;
    membership.siblings <== fundingSiblings;
    isMint * (membership.root - fundingRoot) === 0;

    // The authenticated append index identifies an immutable funding leaf.
    // Each leaf is issued once without truncating a secret-derived hash.
    component spent = CheckpointMapUpdate(privateLevels);
    spent.leaves <== [0, 1];
    spent.bits <== indexBits.out;
    spent.siblings <== spentSiblings;
    isMint * (spent.roots[0] - previousSpentRoot) === 0;
    nextSpentRoot <== previousSpentRoot + isMint * (spent.roots[1] - previousSpentRoot);
}

template CheckpointSlot(privateLevels, fundingDepth) {
    signal input scope;
    signal input asset;
    signal input sequence;
    signal input previousBalanceRoot;
    signal input previousSpentRoot;
    signal input fundingRoot;
    signal input fundingCount;
    signal input destination[2];
    signal input action;
    signal input amount;
    signal input positions[2];
    signal input keys[2][2];
    signal input recipientKeyPreimage[2];
    signal input balances[2];
    signal input nonces[2];
    signal input blindings[2][2];
    signal input siblings[2][privateLevels][3];
    signal input recipientNew;
    signal input memoDigest[2];
    signal input salt;
    signal input signature[3];
    signal input fundingSecret;
    signal input fundingIndex;
    signal input fundingSiblings[fundingDepth];
    signal input spentSiblings[privateLevels][3];
    signal output receipt;
    signal output nextBalanceRoot;
    signal output nextSpentRoot;
    signal output isIdle;
    signal output isBurn;
    signal output burnedAmount;

    component actionBits = Num2Bits(2);
    actionBits.in <== action;
    isBurn <== actionBits.out[0] * actionBits.out[1];
    signal isMint <== actionBits.out[0] - isBurn;
    signal isTransfer <== actionBits.out[1] - isBurn;
    isIdle <== 1 - actionBits.out[0] - actionBits.out[1] + isBurn;
    signal senderActive <== actionBits.out[1];
    signal recipientActive <== isTransfer + isMint;

    component amountRange = Num2Bits(64);
    amountRange.in <== amount;
    component amountIsZero = IsZero();
    amountIsZero.in <== amount;
    amountIsZero.out === isIdle;
    component saltIsZero = IsZero();
    saltIsZero.in <== salt;
    saltIsZero.out === 0;
    component samePosition = IsEqual();
    samePosition.in <== positions;
    isTransfer * samePosition.out === 0;

    component memoRanges[2];
    for (var limb = 0; limb < 2; limb++) {
        memoRanges[limb] = Num2Bits(128);
        memoRanges[limb].in <== memoDigest[limb];
    }

    signal senderAmount <== senderActive * amount;
    signal recipientAmount <== recipientActive * amount;
    component sender = CheckpointBalanceLeg(privateLevels, 0);
    sender.enabled <== senderActive;
    sender.isNew <== 0;
    sender.scope <== scope;
    sender.asset <== asset;
    sender.previousRoot <== previousBalanceRoot;
    sender.position <== positions[0];
    sender.key <== keys[0];
    sender.keyPreimage <== [0, 0];
    sender.balances <== [balances[0], balances[0] - senderAmount];
    sender.nonce <== nonces[0];
    sender.blindings <== blindings[0];
    sender.siblings <== siblings[0];

    component recipient = CheckpointBalanceLeg(privateLevels, 1);
    recipient.enabled <== recipientActive;
    recipient.isNew <== recipientNew;
    recipient.scope <== scope;
    recipient.asset <== asset;
    recipient.previousRoot <== sender.nextRoot;
    recipient.position <== positions[1];
    recipient.key <== keys[1];
    recipient.keyPreimage <== recipientKeyPreimage;
    recipient.balances <== [balances[1], balances[1] + recipientAmount];
    recipient.nonce <== nonces[1];
    recipient.blindings <== blindings[1];
    recipient.siblings <== siblings[1];
    nextBalanceRoot <== recipient.nextRoot;

    var INTENT_DOMAIN = 34689463512435089962557538904301582355673354598903787623020451377; // TSN_PC_CHECKPOINT_INTENT_V1
    component intent = Poseidon(15);
    intent.inputs <== [INTENT_DOMAIN, scope, asset, action, senderActive * positions[0],
        senderActive * nonces[0], recipientActive * positions[1], recipientActive * keys[1][0],
        recipientActive * keys[1][1], amount, isBurn * destination[0], isBurn * destination[1],
        memoDigest[0], memoDigest[1], salt];

    component signaturePoint = BabyCheck();
    signaturePoint.x <== signature[0];
    signaturePoint.y <== signature[1];
    component approval = EdDSAPoseidonVerifier();
    approval.enabled <== senderActive;
    approval.Ax <== keys[0][0];
    approval.Ay <== keys[0][1];
    approval.R8x <== signature[0];
    approval.R8y <== signature[1];
    approval.S <== signature[2];
    approval.M <== intent.out;

    component funding = CheckpointFunding(privateLevels, fundingDepth);
    funding.isMint <== isMint;
    funding.scope <== scope;
    funding.asset <== asset;
    funding.recipientPosition <== positions[1];
    funding.recipientKey <== keys[1];
    funding.amount <== amount;
    funding.memoDigest <== memoDigest;
    funding.salt <== salt;
    funding.fundingRoot <== fundingRoot;
    funding.fundingCount <== fundingCount;
    funding.fundingSecret <== fundingSecret;
    funding.fundingIndex <== fundingIndex;
    funding.fundingSiblings <== fundingSiblings;
    funding.previousSpentRoot <== previousSpentRoot;
    funding.spentSiblings <== spentSiblings;
    nextSpentRoot <== funding.nextSpentRoot;

    burnedAmount <== isBurn * amount;
    var SLOT_DOMAIN = 529319206427537383461876509159875219050191570788966710859313; // TSN_PC_CHECKPOINT_SLOT_V1
    component slotReceipt = Poseidon(7);
    slotReceipt.inputs <== [SLOT_DOMAIN, scope, asset, sequence, intent.out, memoDigest[0], memoDigest[1]];
    receipt <== slotReceipt.out;
}
