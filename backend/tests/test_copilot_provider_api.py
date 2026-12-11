from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.auth import UserResponse, get_current_user
from app.api.copilot import CopilotProviderStatus, _public_status, router
from app.api.gateway_admin import (
    TargetCreate,
    _normalize_connection_method,
    _normalize_provider,
)
from app.rag.generator import Generator


class CopilotProviderApiTests(unittest.TestCase):
    @staticmethod
    def _client(role: str = "admin") -> TestClient:
        app = FastAPI()
        app.include_router(router, prefix="/api/copilot")
        app.dependency_overrides[get_current_user] = lambda: UserResponse(
            id=1,
            email="admin@example.test",
            name="Admin",
            role=role,
            auth_source="legacy",
        )
        return TestClient(app)

    def test_status_exposes_host_mode_but_never_credentials_or_device_codes(self) -> None:
        with patch("app.api.copilot.settings.copilot_cli_url", "http://host.docker.internal:8091"):
            status = _public_status(
                {
                    "state": "connected",
                    "cli_installed": True,
                    "authenticated": True,
                    "session_connected": True,
                    "extension_installed": True,
                    "user_code": "ABCD-1234",
                    "verification_uri": "https://github.com/login/device",
                    "access_token": "must-not-escape",
                    "token": "must-not-escape",
                    "auth_mode": "session",
                }
            )

        payload = status.model_dump()
        self.assertEqual(payload["state"], "connected")
        self.assertEqual(payload["authenticated"], True)
        self.assertEqual(payload["auth_mode"], "session")
        self.assertEqual(payload["session_connected"], True)
        self.assertEqual(payload["extension_installed"], True)
        self.assertEqual(payload["base_url"], "http://host.docker.internal:8091")
        self.assertNotIn("user_code", payload)
        self.assertNotIn("verification_uri", payload)
        self.assertNotIn("token", payload)
        self.assertNotIn("access_token", payload)
        self.assertNotIn("ABCD-1234", str(payload))
        self.assertNotIn("must-not-escape", str(payload))

    def test_status_exposes_not_connected_session_without_claim_details(self) -> None:
        with patch("app.api.copilot.settings.copilot_auth_mode", "session"):
            status = _public_status(
                {
                    "state": "not_connected",
                    "cli_installed": None,
                    "authenticated": False,
                    "session_connected": False,
                    "extension_installed": True,
                    "auth_mode": "session",
                    "sessionId": "private-session-id",
                    "token": "private-bridge-token",
                }
            )

        payload = status.model_dump()
        self.assertEqual(payload["state"], "not_connected")
        self.assertFalse(payload["authenticated"])
        self.assertFalse(payload["session_connected"])
        self.assertTrue(payload["extension_installed"])
        self.assertNotIn("private-session-id", str(payload))
        self.assertNotIn("private-bridge-token", str(payload))

    def test_status_keeps_inactive_app_session_distinct(self) -> None:
        status = _public_status(
            {
                "state": "not_active",
                "cli_installed": None,
                "authenticated": False,
                "session_connected": False,
                "extension_installed": True,
                "auth_mode": "session",
            }
        )

        self.assertEqual(status.state, "not_active")
        self.assertIn("tenderwriter_copilot_bridge_connect", status.message)
        self.assertFalse(status.session_connected)

    def test_status_normalizes_connected_without_authentication(self) -> None:
        status = _public_status(
            {
                "state": "connected",
                "cli_installed": True,
                "authenticated": False,
            }
        )

        self.assertEqual(status.state, "not_authenticated")

        missing_cli = _public_status(
            {
                "state": "not_installed",
                "cli_installed": False,
                "authenticated": False,
            }
        )
        self.assertEqual(missing_cli.state, "not_installed")

    def test_gateway_target_normalizes_as_its_own_provider(self) -> None:
        method = _normalize_connection_method(
            "copilot_cli", "copilot", "http://host.docker.internal:8091"
        )

        self.assertEqual(method, "copilot_cli")
        self.assertEqual(
            _normalize_provider("copilot", method, "http://host.docker.internal:8091"),
            "copilot",
        )

    def test_gateway_target_accepts_the_global_search_route(self) -> None:
        target = TargetCreate(
            route_key="global",
            connection_method="copilot_cli",
            provider="copilot",
            base_url="http://host.docker.internal:8091",
            model_name="auto",
            enabled=True,
            priority=1,
        )

        self.assertEqual(target.route_key, "global")
        self.assertEqual(target.provider, "copilot")

    def test_copilot_target_uses_the_existing_openai_compatible_runtime_path(self) -> None:
        generator = Generator(
            base_url="http://host.docker.internal:8091",
            model="auto",
            provider="copilot",
        )

        self.assertEqual(generator.base_url, "http://host.docker.internal:8091/v1")
        self.assertTrue(generator._uses_openai_compatible_chat_api())
        self.assertEqual(
            generator._openai_chat_url(),
            "http://host.docker.internal:8091/v1/chat/completions",
        )

    def test_status_request_sends_only_the_configured_bridge_secret(self) -> None:
        fake_response = Mock()
        fake_response.json.return_value = {
            "state": "connected",
            "cli_installed": True,
            "authenticated": True,
        }
        fake_response.raise_for_status.return_value = None
        fake_client = AsyncMock()
        fake_client.request = AsyncMock(return_value=fake_response)
        fake_context = AsyncMock()
        fake_context.__aenter__.return_value = fake_client
        fake_context.__aexit__.return_value = False

        with (
            patch("app.api.copilot.settings.copilot_cli_secret", "bridge-secret-test-value"),
            patch("app.api.copilot.settings.copilot_cli_url", "http://host.docker.internal:8091"),
            patch("app.api.copilot.httpx.AsyncClient", return_value=fake_context),
        ):
            from app.api.copilot import _request_provider

            response = asyncio.run(_request_provider("/status"))

        self.assertTrue(response.authenticated)
        fake_client.request.assert_awaited_once_with(
            "GET",
            "http://host.docker.internal:8091/status",
            headers={"Authorization": "Bearer bridge-secret-test-value"},
        )

    def test_status_reports_a_clear_recovery_step_when_the_host_relay_is_offline(self) -> None:
        fake_client = AsyncMock()
        fake_client.request = AsyncMock(side_effect=httpx.ConnectError("offline"))
        fake_context = AsyncMock()
        fake_context.__aenter__.return_value = fake_client
        fake_context.__aexit__.return_value = False

        with (
            patch("app.api.copilot.settings.copilot_cli_secret", "bridge-secret-test-value"),
            patch("app.api.copilot.settings.copilot_cli_url", "http://host.docker.internal:8091"),
            patch("app.api.copilot.httpx.AsyncClient", return_value=fake_context),
        ):
            from app.api.copilot import _request_provider

            response = asyncio.run(_request_provider("/status"))

        self.assertEqual(response.state, "error")
        self.assertFalse(response.session_connected)
        self.assertIn("start_copilot_bridge.bat", response.message)

    def test_status_endpoint_is_admin_only_and_returns_only_safe_fields(self) -> None:
        status = CopilotProviderStatus(
            state="not_authenticated",
            cli_installed=True,
            authenticated=False,
            message="Autenticazione Copilot CLI richiesta.",
        )
        with patch("app.api.copilot._request_provider", new_callable=AsyncMock) as request:
            request.return_value = status
            with self._client() as client:
                response = client.get("/api/copilot/status")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["state"], "not_authenticated")
        self.assertNotIn("token", response.json())
        self.assertNotIn("access_token", response.json())

        with self._client(role="editor") as client:
            forbidden = client.post("/api/copilot/connect")
        self.assertEqual(forbidden.status_code, 403)

        with self._client() as client:
            disabled_device_login = client.post("/api/copilot/connect")
        self.assertEqual(disabled_device_login.status_code, 409)


if __name__ == "__main__":
    unittest.main()
