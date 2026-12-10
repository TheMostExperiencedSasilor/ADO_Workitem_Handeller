import re
from threading import Lock

from flask import Blueprint, jsonify, request

from services.ado_session import ado_session_generation, get_ado_client
from services.ai_client import AiClient, AiServiceError
from services.ai_page_context import read_page_context
from services.ai_session import ai_status, clear_ai_session, connect_ai_session, get_ai_session
from services.test_case_browser import positive_id
from services.test_step_rewrite import REWRITE_INSTRUCTIONS, read_rewrite_steps, validate_rewrite

chat_bp = Blueprint("chat", __name__, url_prefix="/api/chat")
_rewrite_lock = Lock()


@chat_bp.errorhandler(AiServiceError)
def ai_error(error):
    return jsonify({"error": str(error)}), error.status


def payload_object():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ValueError("A JSON object is required.")
    return payload


@chat_bp.get("/status")
def status():
    return jsonify(ai_status())


@chat_bp.post("/connect")
def connect():
    token = payload_object().get("token")
    if not isinstance(token, str) or not token.strip() or len(token) > 4096:
        raise ValueError("A GitHub PAT is required for Copilot.")
    return jsonify(connect_ai_session(token.strip()))


@chat_bp.post("/disconnect")
def disconnect():
    clear_ai_session()
    return jsonify(ai_status())


@chat_bp.post("")
def chat():
    payload = payload_object()
    message = payload.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > 16000:
        raise ValueError("Enter a message of 1 to 16000 characters.")
    ids = payload.get("ids", [])
    if not isinstance(ids, list) or len(ids) > 20 or any(
        not re.fullmatch(r"[1-9][0-9]{0,9}", str(item)) for item in ids
    ):
        raise ValueError("Enter up to 20 positive work-item IDs.")
    current_work_item = payload.get("currentWorkItemId")
    if current_work_item is not None:
        current_work_item = positive_id(current_work_item)
        if ids:
            raise ValueError("Choose Current Work Item or attach work-item IDs.")
        ids = [current_work_item]
    history = payload.get("history", [])
    if not isinstance(history, list) or len(history) > 20 or any(
        not isinstance(turn, dict) or turn.get("role") not in ("user", "assistant")
        or not isinstance(turn.get("content"), str) or len(turn["content"]) > 16000
        for turn in history
    ):
        raise ValueError("Conversation history must contain up to 20 user/assistant messages of at most 16000 characters each.")
    current = get_ai_session()
    history = [{"role": turn["role"], "content": turn["content"]} for turn in history]
    ids = list(dict.fromkeys(int(item) for item in ids))
    generation = ado_session_generation()
    context = get_ado_client().read_work_items(ids) if ids else []
    if ids and generation != ado_session_generation():
        raise AiServiceError("ADO connection changed. Review your attachments and try again.", 409)
    if current_work_item is not None:
        context = [item for item in context if item.get("id") == current_work_item]
        if not context:
            raise AiServiceError("The current work item could not be read from Azure DevOps.", 404)
    raw_page = payload.get("pageContext")
    page_context = read_page_context(raw_page, generation)
    source_generation = raw_page.get("adoSessionGeneration") if raw_page else None
    if source_generation is not None and (type(source_generation) is not int or source_generation != generation):
        history = []
    answer = AiClient(current.token).chat(message.strip(), history=history, context=context,
                                          page_context=page_context)
    return jsonify({"answer": answer, "contextIds": ids})


@chat_bp.post("/rewrite-test-steps")
def rewrite_test_steps():
    payload = payload_object()
    steps = read_rewrite_steps(payload.get("steps"))
    current = get_ai_session()
    if not _rewrite_lock.acquire(blocking=False):
        raise AiServiceError("A test steps rewrite is already running. Wait for it to finish, then try again.", 409)
    try:
        answer = AiClient(current.token).rewrite_test_steps(steps, instructions=REWRITE_INSTRUCTIONS)
        return jsonify({"steps": validate_rewrite(answer, steps)})
    finally:
        _rewrite_lock.release()
