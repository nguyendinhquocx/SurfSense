"""The visitor replies being written, so the owner can stop one and the host is not flooded.

In memory: the API is one process. With several workers this would neither stop
another worker's reply nor hold the limit across them.
"""

import threading
from dataclasses import dataclass, field

MAX_GUEST_REPLIES = 2


@dataclass(eq=False)
class GuestRun:
    share_id: int
    visitor: str
    # Set when the owner changes the link; nothing more is sent after it.
    stopped: threading.Event = field(default_factory=threading.Event)


class GuestRuns:
    def __init__(self, limit: int = MAX_GUEST_REPLIES) -> None:
        self._limit = limit
        self._lock = threading.Lock()
        self._runs: set[GuestRun] = set()

    def start(self, share_id: int, visitor: str) -> GuestRun | None:
        """A place for a reply, or None when the host or this visitor is busy."""
        with self._lock:
            if len(self._runs) >= self._limit or any(
                run.visitor == visitor for run in self._runs
            ):
                return None
            run = GuestRun(share_id, visitor)
            self._runs.add(run)
            return run

    def finish(self, run: GuestRun) -> None:
        with self._lock:
            self._runs.discard(run)

    def stop(self, share_id: int) -> None:
        """Stop a link's replies. Call only after the change is committed: a reply
        that registers later reads the new row, one registered earlier is here."""
        with self._lock:
            for run in self._runs:
                if run.share_id == share_id:
                    run.stopped.set()
