"""Initial ingress contains the signed intent and private note, before funding approval."""
from .payment_authorization_fields import PaymentAuthorizationFields
from .tcap_deposit_permit import TcapDepositPermit
from pydantic import Field


class CreateIntentRequest(PaymentAuthorizationFields):
    senderFundingDepositPermit: TcapDepositPermit = Field(..., repr=False)
