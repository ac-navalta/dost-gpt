"""Thread-safe bounded LRU + TTL cache to protect free-tier Gemini RPM/RPD quotas."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict


class TTLCache[K, V]:
    """In-memory bounded LRU cache with per-entry time-to-live expiration."""

    def __init__(self, *, maxsize: int = 256, ttl_seconds: float = 900.0) -> None:
        self._maxsize = max(1, maxsize)
        self._ttl_seconds = ttl_seconds
        self._store: OrderedDict[K, tuple[float, V]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: K) -> V | None:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if now >= expires_at:
                del self._store[key]
                return None
            self._store.move_to_end(key)
            return value

    def set(self, key: K, value: V) -> None:
        expires_at = time.monotonic() + self._ttl_seconds
        with self._lock:
            self._store[key] = (expires_at, value)
            self._store.move_to_end(key)
            while len(self._store) > self._maxsize:
                self._store.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._store)
