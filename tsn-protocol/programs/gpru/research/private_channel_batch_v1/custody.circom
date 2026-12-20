pragma circom 2.1.8;

include "custody_operations.circom";

// One funded mint, two ordered transfers and one burn form one transition.
// Intermediate roots and the funding spend marker remain private.
template PrivateChannelCustodyBatch(depth, spentDepth) {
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
    signal input withdrawalClaim;
    signal input memoHigh;
    signal input memoLow;

    signal input mintPosition;
    signal input mintKey[2];
    signal input mintKeyPreimage[2];
    signal input mintBalance;
    signal input mintNonce;
    signal input mintBlindings[2];
    signal input mintSiblings[depth];
    signal input mintAmount;
    signal input mintRecipientSalt;
    signal input fundingSecret;
    signal input fundingIndex;
    signal input fundingSiblings[32];
    signal input spentSiblings[spentDepth];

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

    signal input burnPosition;
    signal input burnKey[2];
    signal input burnKeyPreimage[2];
    signal input burnBalance;
    signal input burnNonce;
    signal input burnBlindings[2];
    signal input burnSiblings[depth];
    signal input burnSalt;
    signal input burnSignature[3];

    component mint = ChannelFundedMint(depth, spentDepth);
    mint.scope <== scope;
    mint.asset <== asset;
    mint.position <== mintPosition;
    mint.key <== mintKey;
    mint.keyPreimage <== mintKeyPreimage;
    mint.balance <== mintBalance;
    mint.nonce <== mintNonce;
    mint.blindings <== mintBlindings;
    mint.siblings <== mintSiblings;
    mint.amount <== mintAmount;
    mint.recipientSalt <== mintRecipientSalt;
    mint.fundingRoot <== fundingRoot;
    mint.fundingCount <== fundingCount;
    mint.fundingSecret <== fundingSecret;
    mint.fundingIndex <== fundingIndex;
    mint.fundingSiblings <== fundingSiblings;
    mint.spentSiblings <== spentSiblings;

    component burn = ChannelBurn(depth);
    burn.scope <== scope;
    burn.asset <== asset;
    burn.sequence <== firstSequence + 2;
    burn.position <== burnPosition;
    burn.key <== burnKey;
    burn.keyPreimage <== burnKeyPreimage;
    burn.balance <== burnBalance;
    burn.nonce <== burnNonce;
    burn.blindings <== burnBlindings;
    burn.siblings <== burnSiblings;
    burn.salt <== burnSalt;
    burn.signature <== burnSignature;
    burn.amount <== withdrawalAmount;
    burn.destination <== [destinationHigh, destinationLow];
    burn.memo <== [memoHigh, memoLow];

    component transfers = PrivateChannelTransferBatch(depth);
    transfers.scope <== scope;
    transfers.asset <== asset;
    transfers.previousRoot <== mint.balanceRoots[1];
    transfers.nextRoot <== burn.balanceRoots[0];
    transfers.firstSequence <== firstSequence;
    transfers.receiptDigest <== receiptDigest;
    transfers.positions <== positions;
    transfers.keys <== keys;
    transfers.keyPreimages <== keyPreimages;
    transfers.balancesBefore <== balancesBefore;
    transfers.balancesAfter <== balancesAfter;
    transfers.spendNonces <== spendNonces;
    transfers.beforeBlindings <== beforeBlindings;
    transfers.afterBlindings <== afterBlindings;
    transfers.siblings <== siblings;
    transfers.amounts <== amounts;
    transfers.salts <== salts;
    transfers.memoDigests <== memoDigests;
    transfers.signatures <== signatures;

    var STATE_DOMAIN = 8076770117607687125645734824692032240661883614813705777; // TSN_PC_CUSTODY_STATE_V1
    component predecessor = Poseidon(5);
    predecessor.inputs <== [STATE_DOMAIN, scope, asset, mint.balanceRoots[0], mint.spentRoots[0]];
    component successor = Poseidon(5);
    successor.inputs <== [STATE_DOMAIN, scope, asset, burn.balanceRoots[1], mint.spentRoots[1]];
    previousRoot === predecessor.out;
    nextRoot === successor.out;
    withdrawalClaim === burn.claim;
}

component main { public [scope, asset, previousRoot, nextRoot, firstSequence, receiptDigest,
    fundingRoot, fundingCount, withdrawalAmount, destinationHigh, destinationLow,
    withdrawalClaim, memoHigh, memoLow] } = PrivateChannelCustodyBatch(4, 16);
