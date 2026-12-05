"""Discovery shell for Receiver work dispatch to the independent Prover."""
import unittest

from cases.remote_prover_work.default_preparer import test_existing_node_preparer_remains_default
from cases.remote_prover_work.outage import test_remote_outage_remains_retryable
from cases.remote_prover_work.setup import set_up
from cases.remote_prover_work.stale_work import test_opt_in_rejects_stale_work_without_falling_back


class RemoteProverWorkTests(unittest.IsolatedAsyncioTestCase):
    setUp = set_up
    test_existing_node_preparer_remains_default = test_existing_node_preparer_remains_default
    test_opt_in_rejects_stale_work_without_falling_back = test_opt_in_rejects_stale_work_without_falling_back
    test_remote_outage_remains_retryable = test_remote_outage_remains_retryable
