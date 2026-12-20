pragma circom 2.1.8;

include "transfers.circom";

template ChannelCustodyBalanceUpdate(depth) {
    signal input scope;
    signal input asset;
    signal input position;
    signal input key[2];
    signal input keyPreimage[2];
    signal input balances[2];
    signal input nonces[2];
    signal input blindings[2];
    signal input siblings[depth];
    signal output roots[2];

    component keyCheck = ChannelSpendKey();
    keyCheck.key <== key;
    keyCheck.preimage <== keyPreimage;

    component balanceRange[2];
    component nonceRange[2];
    component nonzeroBlinding[2];
    for (var state = 0; state < 2; state++) {
        balanceRange[state] = Num2Bits(64);
        balanceRange[state].in <== balances[state];
        nonceRange[state] = Num2Bits(64);
        nonceRange[state].in <== nonces[state];
        nonzeroBlinding[state] = IsZero();
        nonzeroBlinding[state].in <== blindings[state];
        nonzeroBlinding[state].out === 0;
    }
    component unchangedBlinding = IsZero();
    unchangedBlinding.in <== blindings[1] - blindings[0];
    unchangedBlinding.out === 0;

    component update = ChannelBalanceUpdate(depth);
    update.scope <== scope;
    update.asset <== asset;
    update.position <== position;
    update.key <== key;
    update.balances <== balances;
    update.nonces <== nonces;
    update.blindings <== blindings;
    update.siblings <== siblings;
    roots <== update.roots;
}

template ChannelFundedMint(depth, spentDepth) {
    signal input scope;
    signal input asset;
    signal input position;
    signal input key[2];
    signal input keyPreimage[2];
    signal input balance;
    signal input nonce;
    signal input blindings[2];
    signal input siblings[depth];
    signal input amount;
    signal input recipientSalt;
    signal input fundingRoot;
    signal input fundingCount;
    signal input fundingSecret;
    signal input fundingIndex;
    signal input fundingSiblings[32];
    signal input spentSiblings[spentDepth];
    signal output balanceRoots[2];
    signal output spentRoots[2];

    component amountRange = Num2Bits(64);
    amountRange.in <== amount;
    component zeroAmount = IsZero();
    zeroAmount.in <== amount;
    zeroAmount.out === 0;
    component zeroSalt = IsZero();
    zeroSalt.in <== recipientSalt;
    zeroSalt.out === 0;
    component zeroSecret = IsZero();
    zeroSecret.in <== fundingSecret;
    zeroSecret.out === 0;

    var MINT_DOMAIN = 31549883271905027886232835207578207862364997274261041; // TSN_PC_MINT_BINDING_V1
    var NOTE_DOMAIN = 1880519585075378862971854540099064911735248433; // GPRU_FUNDING_NOTE_DOMAIN_V1
    var FUNDED_LEAF_DOMAIN = 7345779629200698683464734587914033020491313; // GPRU_FUNDED_LEAF_DOMAIN_V1
    var FUNDING_NULLIFIER_DOMAIN = 2067653150050877929286087838257825941301032058674988668465;
    component mintBinding = Poseidon(8);
    mintBinding.inputs <== [MINT_DOMAIN, scope, asset, position, key[0], key[1], amount, recipientSalt];
    component note = Poseidon(3);
    note.inputs <== [NOTE_DOMAIN, fundingSecret, mintBinding.out];
    component zeroNote = IsZero();
    zeroNote.in <== note.out;
    zeroNote.out === 0;
    component leaf = Poseidon(4);
    leaf.inputs <== [FUNDED_LEAF_DOMAIN, note.out, asset, amount];

    component indexBits = Num2Bits(32);
    indexBits.in <== fundingIndex;
    component countBits = Num2Bits(33);
    countBits.in <== fundingCount;
    component withinCapacity = LessEqThan(33);
    withinCapacity.in <== [fundingCount, 1 << 32];
    withinCapacity.out === 1;
    component inPrefix = LessThan(33);
    inPrefix.in <== [fundingIndex, fundingCount];
    inPrefix.out === 1;

    // TCAP authenticates this root/count pair outside the circuit.
    component membership = TinDebitPathBits(32);
    membership.leaf <== leaf.out;
    membership.bits <== indexBits.out;
    membership.siblings <== fundingSiblings;
    fundingRoot === membership.root;

    component nullifier = Poseidon(2);
    nullifier.inputs <== [FUNDING_NULLIFIER_DOMAIN, fundingSecret];
    component zeroNullifier = IsZero();
    zeroNullifier.in <== nullifier.out;
    zeroNullifier.out === 0;
    component spentKey = Poseidon(1);
    spentKey.inputs[0] <== nullifier.out;
    component zeroSpentKey = IsZero();
    zeroSpentKey.in <== spentKey.out;
    zeroSpentKey.out === 0;
    // This synthetic sparse map uses the low bits of the canonical key. A
    // collision with an occupied leaf rejects issuance in the experiment.
    component spentBits = Num2Bits_strict();
    spentBits.in <== spentKey.out;
    component spentPaths[2];
    for (var state = 0; state < 2; state++) {
        spentPaths[state] = TinDebitPathBits(spentDepth);
        spentPaths[state].leaf <== state * spentKey.out;
        spentPaths[state].siblings <== spentSiblings;
        for (var i = 0; i < spentDepth; i++) {
            spentPaths[state].bits[i] <== spentBits.out[i];
        }
        spentRoots[state] <== spentPaths[state].root;
    }

    component update = ChannelCustodyBalanceUpdate(depth);
    update.scope <== scope;
    update.asset <== asset;
    update.position <== position;
    update.key <== key;
    update.keyPreimage <== keyPreimage;
    update.balances <== [balance, balance + amount];
    update.nonces <== [nonce, nonce];
    update.blindings <== blindings;
    update.siblings <== siblings;
    balanceRoots <== update.roots;
}

template ChannelBurn(depth) {
    signal input scope;
    signal input asset;
    signal input sequence;
    signal input position;
    signal input key[2];
    signal input keyPreimage[2];
    signal input balance;
    signal input nonce;
    signal input blindings[2];
    signal input siblings[depth];
    signal input salt;
    signal input signature[3];
    signal input amount;
    signal input destination[2];
    signal input memo[2];
    signal output balanceRoots[2];
    signal output claim;

    component sequenceRange = Num2Bits(64);
    sequenceRange.in <== sequence;
    component amountRange = Num2Bits(64);
    amountRange.in <== amount;
    component zeroAmount = IsZero();
    zeroAmount.in <== amount;
    zeroAmount.out === 0;
    component zeroSalt = IsZero();
    zeroSalt.in <== salt;
    zeroSalt.out === 0;
    component destinationRange[2];
    component memoRange[2];
    component zeroDestination[2];
    for (var limb = 0; limb < 2; limb++) {
        destinationRange[limb] = Num2Bits(128);
        destinationRange[limb].in <== destination[limb];
        memoRange[limb] = Num2Bits(128);
        memoRange[limb].in <== memo[limb];
        zeroDestination[limb] = IsZero();
        zeroDestination[limb].in <== destination[limb];
    }
    zeroDestination[0].out * zeroDestination[1].out === 0;

    component update = ChannelCustodyBalanceUpdate(depth);
    update.scope <== scope;
    update.asset <== asset;
    update.position <== position;
    update.key <== key;
    update.keyPreimage <== keyPreimage;
    update.balances <== [balance, balance - amount];
    update.nonces <== [nonce, nonce + 1];
    update.blindings <== blindings;
    update.siblings <== siblings;
    balanceRoots <== update.roots;

    var BURN_DOMAIN = 123241731530879014958442475526219028729022990210609; // TSN_PC_BURN_INTENT_V1
    var CLAIM_DOMAIN = 2067653150107567910955009665631247774111799640946202596913; // TSN_PC_WITHDRAW_CLAIM_V1
    component intent = Poseidon(14);
    intent.inputs <== [BURN_DOMAIN, scope, asset, sequence, position, key[0], key[1], nonce, amount,
                       destination[0], destination[1], memo[0], memo[1], salt];

    component signaturePoint = BabyCheck();
    signaturePoint.x <== signature[0];
    signaturePoint.y <== signature[1];
    component approval = EdDSAPoseidonVerifier();
    approval.enabled <== 1;
    approval.Ax <== key[0];
    approval.Ay <== key[1];
    approval.R8x <== signature[0];
    approval.R8y <== signature[1];
    approval.S <== signature[2];
    approval.M <== intent.out;

    component claimHash = Poseidon(5);
    claimHash.inputs <== [CLAIM_DOMAIN, scope, asset, sequence, intent.out];
    claim <== claimHash.out;
}
