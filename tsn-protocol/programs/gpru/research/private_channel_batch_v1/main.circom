pragma circom 2.1.8;

include "transfers.circom";

component main { public [scope, asset, previousRoot, nextRoot, firstSequence, receiptDigest] } = PrivateChannelTransferBatch(4);
