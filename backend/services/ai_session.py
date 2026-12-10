from dataclasses import dataclass, field
from threading import RLock

from services.ai_client import AiClient


@dataclass(frozen=True)
class AiSession:
    token: str = field(repr=False)


_lock = RLock()
_session: AiSession | None = None
_generation = 0


def clear_ai_session():
    global _session, _generation
    with _lock:
        _session = None
        _generation += 1


def ai_status():
    with _lock:
        return {"connected": _session is not None}


def connect_ai_session(token):
    global _session
    with _lock:
        clear_ai_session()
        generation = _generation
    AiClient(token).check_authentication()
    with _lock:
        if _generation != generation:
            raise ValueError("Copilot connection changed. Connect again if needed.")
        _session = AiSession(token)
        return ai_status()


def get_ai_session():
    with _lock:
        current = _session
    if current is None:
        raise ValueError("AI is not connected. Enter your GitHub PAT under Setup and click Connect to Copilot.")
    return current
