"""Discover the cross-language TIN exit owner-authorization regression."""
import unittest
from cases.tin_exit.test_approval import test_approval


class TinExitApprovalTests(unittest.TestCase):
    test_approval = test_approval
