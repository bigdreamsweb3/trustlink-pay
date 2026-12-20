from server import runtime as server


def test_authorized_funding_projection_matches_attestation(self):
    work = {
        **self.work,
        "kind": "AUTHORIZED_FUNDING",
        "verification": {},
    }
    evidence = {
        "verifiedPayload": {
            "senderFundingDepositPermit": {"terms": {"amountBaseUnits": "1000"}},
            "senderFundingMode": "tcap_funded_note_v1",
            "tcapCreditTransition": self.transition,
        },
        "verificationType": "TSN_TCAP_GPRU_HIDDEN_HEAD_V1",
    }
    attestation = server._sign_node_verification(
        work=work,
        status="VERIFIED",
        evidence=evidence,
        verification_type=evidence["verificationType"],
    )
    work["verification"] = {**evidence, "nodeAttestation": attestation}
    server._assert_stored_settlement_attestation(work, self.transition)
