"""A Receiver refusal reaches the owner as guidance; the cause stays in gated logs."""
from unittest.mock import AsyncMock, patch
import httpx
from server import runtime as node
from core.schemas.complete_funding_request import CompleteFundingRequest
from cases.staged_funding.functions.signed_permit_attachment import signed_permit_attachment
from api.handlers.post_complete_funding import post_complete_funding
from api.handlers.funding_attachment_message import funding_attachment_refusal
from fastapi import HTTPException

STALE = "This intent changed after your approval. Review the current allowance and sign the deposit permit again."
UNRECOGNIZED = "The Receiver refused this deposit permit for a reason this client does not recognize. Check the funding approval before retrying."
UNAVAILABLE = "The Receiver is not reachable right now. Retry shortly to check whether the deposit attached."


async def test_attachment_refusal_is_readable_and_sanitized(self):
    work = {**self.work, 'status': 'FUNDING_READY', 'fundingPhase': 'AUTHORIZATION'}
    permit = signed_permit_attachment(self)
    request = CompleteFundingRequest(workId=work['id'], senderPubkey=self.wallet, authorizationSignature=self.payload['senderAuthorizationSignature'],
        expectedStateVersion=work['stateVersion'], authorizationPayloadCommitment='22' * 32, senderFundingDepositPermit=permit)

    def refusal(status, body):
        return httpx.Response(status, json=body) if body is not None else httpx.Response(status, content='<html>stack</html>')

    cases = (
        (refusal(409, {'error': 'STALE_STATE_VERSION'}), 409, STALE, 'STALE_STATE_VERSION'),
        (refusal(404, {'error': 'WORK_NOT_FOUND'}), 404, funding_attachment_refusal('WORK_NOT_FOUND'), 'WORK_NOT_FOUND'),
        (refusal(409, {'error': 'normal prose from an upstream layer'}), 409, UNRECOGNIZED, 'UNRECOGNIZED'),
        (refusal(502, {'error': 'STALE_STATE_VERSION'}), 502, STALE, 'STALE_STATE_VERSION'),
        (refusal(400, None), 400, UNRECOGNIZED, 'UNRECOGNIZED'),
    )
    for response, expected_status, expected_detail, logged_reason in cases:
        with self.subTest(detail=response.status_code, expected=expected_detail[:20]):
            with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=work)), \
                 patch.object(node, 'receiver_request', AsyncMock(return_value=response)), \
                 patch.object(node, '_node_verification_signing_key', return_value=self.key), \
                 patch.object(node, 'solana_rpc', AsyncMock(return_value={'result': 960})), \
                 patch.object(node, 'TSN_LOCAL_FLOW_LOGS', True), \
                 self.assertLogs(node.logger, 'WARNING') as logs:
                with self.assertRaises(HTTPException) as error:
                    await post_complete_funding(node, request)
                self.assertEqual(error.exception.status_code, expected_status)
                self.assertEqual(error.exception.detail, expected_detail)
            self.assertIn(logged_reason, logs.records[0].getMessage())
            self.assertNotIn('normal prose', logs.records[0].getMessage())

    with patch.object(node, '_receiver_work_by_id', AsyncMock(return_value=work)), \
         patch.object(node, 'receiver_request', AsyncMock(side_effect=RuntimeError('unavailable'))), \
         patch.object(node, '_node_verification_signing_key', return_value=self.key), \
         patch.object(node, 'solana_rpc', AsyncMock(return_value={'result': 960})), \
         patch.object(node, 'TSN_LOCAL_FLOW_LOGS', False), \
         self.assertNoLogs(node.logger, 'WARNING'):
        with self.assertRaises(HTTPException) as error:
            await post_complete_funding(node, request)
        self.assertEqual(error.exception.status_code, 503)
        self.assertEqual(error.exception.detail, UNAVAILABLE)
