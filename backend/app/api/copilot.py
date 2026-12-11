from __future__ import annotations

from typing import Literal

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from app.api.auth import UserResponse, get_current_user
from app.config import settings

logger = structlog.get_logger()
router = APIRouter()

_VALID_STATES = {
    "not_installed",
    "not_authenticated",
    "not_connected",
    "not_active",
    "connected",
    "error",
}
_STATE_MESSAGES = {
    "not_installed": "Estensione TenderWriter Copilot non installata sul PC host.",
    "not_authenticated": "Autentica Copilot CLI sul PC host con il comando copilot login.",
    "not_connected": "Nessuna sessione dell’app GitHub Copilot collegata a TenderWriter.",
    "not_active": (
        "Sessione Copilot non attiva: apri la sessione nell’app GitHub Copilot e invoca "
        "tenderwriter_copilot_bridge_connect, poi ripeti la richiesta."
    ),
    "connected": "Sessione dell’app GitHub Copilot collegata a TenderWriter.",
    "error": (
        "Relay host Copilot non raggiungibile. Avvia start_copilot_bridge.bat; "
        "se la sessione app non è più collegata, riconnettila da GitHub Copilot."
    ),
}
_VALID_AUTH_MODES = {"host", "container", "session"}


def _configured_auth_mode() -> Literal["host", "container", "session"]:
    mode = settings.copilot_auth_mode
    return mode if isinstance(mode, str) and mode in _VALID_AUTH_MODES else "session"


class CopilotProviderStatus(BaseModel):
    state: Literal[
        "not_installed",
        "not_authenticated",
        "not_connected",
        "not_active",
        "connected",
        "error",
    ]
    cli_installed: bool | None
    authenticated: bool
    auth_mode: Literal["host", "container", "session"] = "session"
    extension_installed: bool | None = None
    session_connected: bool = False
    base_url: str | None = None
    message: str


def _require_admin(current_user: UserResponse) -> None:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )


def _public_status(payload: object) -> CopilotProviderStatus:
    if not isinstance(payload, dict):
        return CopilotProviderStatus(
            state="error",
            cli_installed=None,
            authenticated=False,
            auth_mode=_configured_auth_mode(),
            extension_installed=None,
            session_connected=False,
            base_url=settings.copilot_cli_url.rstrip("/"),
            message=_STATE_MESSAGES["error"],
        )

    state = payload.get("state")
    if not isinstance(state, str) or state not in _VALID_STATES:
        state = "error"
    authenticated = state == "connected" and payload.get("authenticated") is True
    if not authenticated and state == "connected":
        state = "not_authenticated"

    cli_installed = payload.get("cli_installed")
    if not isinstance(cli_installed, bool):
        cli_installed = None

    return CopilotProviderStatus(
        state=state,
        cli_installed=cli_installed,
        authenticated=authenticated,
        auth_mode=(
            payload.get("auth_mode")
            if isinstance(payload.get("auth_mode"), str) and payload.get("auth_mode") in _VALID_AUTH_MODES
            else _configured_auth_mode()
        ),
        extension_installed=(
            payload.get("extension_installed")
            if isinstance(payload.get("extension_installed"), bool)
            else None
        ),
        session_connected=payload.get("session_connected") is True,
        base_url=settings.copilot_cli_url.rstrip("/"),
        message=_STATE_MESSAGES[state],
    )


async def _request_provider(path: str, *, method: str = "GET") -> CopilotProviderStatus:
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            if not settings.copilot_cli_secret:
                raise ValueError("Host bridge secret is not configured.")
            response = await client.request(
                method,
                f"{settings.copilot_cli_url.rstrip('/')}{path}",
                headers={"Authorization": f"Bearer {settings.copilot_cli_secret}"},
            )
            response.raise_for_status()
            status_response = _public_status(response.json())
            return status_response.model_copy(
                update={
                    "auth_mode": status_response.auth_mode,
                    "base_url": settings.copilot_cli_url.rstrip("/"),
                }
            )
    except (httpx.RequestError, httpx.HTTPStatusError, ValueError):
        logger.warning("Copilot CLI provider request failed", path=path)
        return CopilotProviderStatus(
            state="error",
            cli_installed=None,
            authenticated=False,
            auth_mode=_configured_auth_mode(),
            extension_installed=None,
            session_connected=False,
            base_url=settings.copilot_cli_url.rstrip("/"),
            message=_STATE_MESSAGES["error"],
        )


@router.get("/status", response_model=CopilotProviderStatus)
async def get_copilot_status(
    current_user: UserResponse = Depends(get_current_user),
) -> CopilotProviderStatus:
    _require_admin(current_user)
    return await _request_provider("/status")


@router.post("/connect", response_model=CopilotProviderStatus)
async def connect_copilot(
    current_user: UserResponse = Depends(get_current_user),
) -> CopilotProviderStatus:
    _require_admin(current_user)
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="Connect a GitHub Copilot app session with tenderwriter_copilot_bridge_connect.",
    )
