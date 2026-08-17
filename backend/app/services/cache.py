"""Tiny in-process TTL cache used to avoid hammering the CoinGecko API.

This is intentionally a minimal abstraction (get/set with a TTL) so it can be
swapped for a Redis-backed implementation later without touching call sites -
see the Roadmap in the README.
"""

import time
from typing import Any


class TTLCache:
    def __init__(self) -> None:
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        entry = self.get_with_ttl(key)
        return None if entry is None else entry[0]

    def get_with_ttl(self, key: str) -> tuple[Any, float] | None:
        """Same as get(), but also reports how many seconds the value still has.

        Callers that need to tell a client when fresh data will exist use the
        remaining TTL - see CoinGeckoService.get_prices_with_ttl.
        """
        entry = self._store.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        remaining = expires_at - time.monotonic()
        if remaining <= 0:
            self._store.pop(key, None)
            return None
        return value, remaining

    def set(self, key: str, value: Any, ttl_seconds: float) -> None:
        self._store[key] = (time.monotonic() + ttl_seconds, value)
