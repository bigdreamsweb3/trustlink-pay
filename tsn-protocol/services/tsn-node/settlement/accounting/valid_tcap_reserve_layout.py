"""Validate the TCAP reserve prefix and the optional native-exit backing record."""
from hashlib import sha256


RESERVE_DISCRIMINATOR = sha256(b"account:TcapReserveStateV1").digest()[:8]


def valid_tcap_reserve_layout(data: bytes) -> bool:
    """Accept the 201-byte reserve, or its 265-byte reconciled form with valid backing."""
    if data[:8] != RESERVE_DISCRIMINATOR:
        return False
    if len(data) == 201:
        return True
    if len(data) != 265 or data[201:209] != b"TCAPEXT1" or not any(data[233:265]):
        return False

    pending = int.from_bytes(data[148:156], "little")
    settled = int.from_bytes(data[156:164], "little")
    native_pending = int.from_bytes(data[209:217], "little")
    native_settled = int.from_bytes(data[217:225], "little")
    payout_carry = int.from_bytes(data[225:233], "little")
    return native_pending <= pending and native_settled <= settled and native_pending + payout_carry < 1 << 64
