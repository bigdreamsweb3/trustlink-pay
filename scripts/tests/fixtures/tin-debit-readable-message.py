"""Synthetic SDK/Node signature interoperability; no service, wallet or RPC access."""
import hashlib
import json
import sys
from nacl.signing import VerifyKey
from settlement.debit.preparation.approval_message import approval_message
from settlement.debit.preparation.opening_message import opening_message
from settlement.debit.preparation.verify_approval import verify_approval
from settlement.debit.preparation.validate_opening import validate_opening

body = json.load(sys.stdin)
packet = body["packet"]
commitment = int(packet["authorizationCommitment"], 16)
owner = bytes.fromhex(body["approval"]["ownerPublicKey"])
owner_pin = hashlib.sha256(owner).hexdigest()
verify_approval(body["approval"], owner_pin, commitment)
VerifyKey(owner).verify(opening_message(packet), bytes.fromhex(body["signedOpening"]["signature"]))
# Use the same BabyJubjub base point as the Node debit fixture.
scan_x = 5299619240641551281634865583518297030282874472190772894086521144482721001553
scan_y = 16950150798460657717958625567821834550301663161624707787222815936182638968203
route = {"lookupCommitment": "01".zfill(64), "gpruElgamalKeyCommitment": packet["routeKeyCommitment"],
         "gpruBalanceScanPublicKeyX": f"{scan_x:064x}", "gpruBalanceScanPublicKeyY": f"{scan_y:064x}",
         "policyCommitment": "04".zfill(64)}
args = {"sender_route": route, "token_id": packet["tokenId"],
        "state": {"heads": {packet["routeKeyCommitment"]: {"sequence": packet["sequence"], "memoCommitment": packet["previousMemoCommitment"]}}}}
opening = validate_opening(body["signedOpening"], leg=0, args=args, owner_commitment=owner_pin, authorization=commitment)
assert opening == {"balance": int(packet["balance"]), "blinding": int(packet["blinding"])}
rejected = 0
for field, value in [("balance", "101"), ("blinding", "18"), ("sequence", "3"),
                     ("previousMemoCommitment", "02".zfill(64)), ("authorizationCommitment", "03".zfill(64)),
                     ("tokenId", 2), ("routeKeyCommitment", "05".zfill(64))]:
    changed = {**body["signedOpening"], field: value}
    try:
        validate_opening(changed, leg=0, args=args, owner_commitment=owner_pin, authorization=commitment)
    except ValueError:
        rejected += 1
    else:
        raise AssertionError("changed opening accepted")
try:
    verify_approval(body["approval"], owner_pin, commitment + 1)
except ValueError:
    rejected += 1
else:
    raise AssertionError("changed payment accepted")
print(json.dumps({"approval": approval_message(commitment).decode(), "opening": opening_message(packet).decode(), "rejectedMutations": rejected}))
