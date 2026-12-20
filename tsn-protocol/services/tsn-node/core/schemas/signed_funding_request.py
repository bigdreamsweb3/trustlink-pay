"""Final immutable funding payload reconstructed only after atomic attachment."""
from pydantic import Field
from .payment_authorization_fields import PaymentAuthorizationFields
from .tcap_deposit_permit import TcapDepositPermit


class SignedFundingRequest(PaymentAuthorizationFields):
    senderFundingDepositPermit: TcapDepositPermit = Field(..., repr=False)
