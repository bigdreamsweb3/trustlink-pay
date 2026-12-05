"""Project a verified TIP route to the native preparation request fields."""
from .contract import ROUTE_FIELDS


def route_facts(route: dict) -> dict:
    return {field: route[field] for field in ROUTE_FIELDS}
