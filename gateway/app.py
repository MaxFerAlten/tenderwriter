import os
import asyncio
import json
import re
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit, urlunsplit

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import AliasChoices, Field, ConfigDict
from pydantic_settings import BaseSettings


_DOCKER_MARKER = Path("/.dockerenv")
_DOCKER_LOOPBACK_HOSTS = {"127.0.0.1", "localhost"}
_INTERNAL_LLAMACPP_HOSTS = {"tw-gateway", "llama-tender", "llama-opencode", "gateway"}


class Settings(BaseSettings):
    """Gateway configuration loaded from environment."""

    model_config = ConfigDict(env_prefix="GATEWAY_", case_sensitive=False)

    tender_upstream: str = Field(
        default="http://llama-tender:8080",
        description="Base URL (without trailing slash) for the tender LLM upstream.",
    )
    opencode_upstream: str = Field(
        default="http://llama-opencode:8080",
        description="Base URL (without trailing slash) for the opencode LLM upstream.",
    )
    tender_dmz_upstream: str | None = Field(
        default=None,
        description="Optional DMZ fallback for tender route.",
    )
    opencode_dmz_upstream: str | None = Field(
        default=None,
        description="Optional DMZ fallback for opencode route.",
    )
    anonymizer_url: str | None = Field(
        default=None,
        description="Optional anonymizer HTTP endpoint to relay external calls. If set, DMZ/externals are sent here with X-Target-Url header.",
    )
    tender_cloud_provider: str | None = Field(
        default=None,
        description="Optional external provider fallback for tender route. Supported: openai, anthropic.",
    )
    openai_base_url: str = Field(
        default="https://api.openai.com",
        description="Base URL for OpenAI API (OpenAI-compatible).",
    )
    openai_api_key: str | None = Field(
        default=None, description="API key used when tender_cloud_provider=openai."
    )
    anthropic_base_url: str = Field(
        default="https://api.anthropic.com",
        description="Base URL for Anthropic Claude API.",
    )
    anthropic_api_key: str | None = Field(
        default=None, description="API key used when tender_cloud_provider=anthropic."
    )
    copilot_cli_secret: str | None = Field(
        default=None,
        description="Shared local secret for the host Copilot CLI bridge.",
    )
    gateway_timeout: float = Field(
        default=1200.0,
        validation_alias=AliasChoices("GATEWAY_TIMEOUT", "GATEWAY_GATEWAY_TIMEOUT"),
        description="HTTP client timeout in seconds for upstream calls.",
    )


def _safe_headers(headers: dict[str, str]) -> dict[str, str]:
    """Drop hop-by-hop headers that should not be forwarded."""
    hop_by_hop = {
        "connection",
        "keep-alive",
        "host",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
    }
    return {k: v for k, v in headers.items() if k.lower() not in hop_by_hop}


def _normalize_openrouter_base(base_url: str) -> str:
    normalized = (base_url or "").rstrip("/")
    suffixes = (
        "/chat/completions",
        "/completions",
        "/models",
    )
    for suffix in suffixes:
        if normalized.endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    return normalized.rstrip("/")


def _running_in_docker() -> bool:
    return _DOCKER_MARKER.exists()


def _normalize_runtime_base(base_url: str) -> str:
    normalized = (base_url or "").rstrip("/")
    if not normalized:
        return normalized

    parsed = urlsplit(normalized)
    hostname = (parsed.hostname or "").lower()
    if hostname not in _DOCKER_LOOPBACK_HOSTS or not _running_in_docker():
        return normalized

    netloc = "host.docker.internal"
    if parsed.port:
        netloc = f"{netloc}:{parsed.port}"

    return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment)).rstrip("/")


def _strip_known_endpoint_suffix(base_url: str) -> str:
    normalized = (base_url or "").rstrip("/")
    suffixes = (
        "/chat/completions",
        "/completions",
        "/models",
    )
    for suffix in suffixes:
        if normalized.lower().endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    return normalized.rstrip("/")


def _llama_provider_mode(base_url: str) -> str:
    parsed = urlsplit(base_url)
    path = parsed.path.rstrip("/").lower()
    hostname = (parsed.hostname or "").lower()
    if path.endswith("/chat/completions"):
        return "openai_chat"
    if path.endswith("/completions"):
        return "openai_completion"
    if path in {"/v1", "/api/v1"} and hostname not in _INTERNAL_LLAMACPP_HOSTS:
        return "openai_chat"
    return "llama_completion"


def _build_llama_url(base_url: str, path: str) -> str:
    normalized = _normalize_runtime_base(base_url)
    mode = _llama_provider_mode(normalized)
    root = _strip_known_endpoint_suffix(normalized)

    if path == "/v1/models" and mode in {"openai_chat", "openai_completion"}:
        return f"{root}/models"

    if path == "/completion":
        if mode == "openai_chat":
            if normalized.lower().endswith("/chat/completions"):
                return normalized
            return f"{root}/chat/completions"
        if mode == "openai_completion":
            if normalized.lower().endswith("/completions"):
                return normalized
            return f"{root}/completions"
        if normalized.lower().endswith("/v1"):
            return f"{normalized[:-3].rstrip('/')}/completion"
        return f"{normalized}/completion"

    if path == "/v1/chat/completions" and mode == "openai_chat":
        if normalized.lower().endswith("/chat/completions"):
            return normalized
        return f"{root}/chat/completions"

    return normalized + path


def _build_openrouter_url(base_url: str, path: str) -> str:
    normalized = _normalize_openrouter_base(base_url)
    if normalized.endswith("/api/v1") or normalized.endswith("/v1"):
        if path == "/completion":
            return f"{normalized}/chat/completions"
        if path == "/v1/chat/completions":
            return f"{normalized}/chat/completions"
        if path == "/v1/models":
            return f"{normalized}/models"
        return normalized + path

    if path == "/completion":
        return f"{normalized}/api/v1/chat/completions"
    if path == "/v1/chat/completions":
        return f"{normalized}/api/v1/chat/completions"
    if path == "/v1/models":
        return f"{normalized}/api/v1/models"
    return normalized + path


def _transform_openrouter_completion_body(body: bytes, candidate: dict) -> bytes:
    if not body:
        return body
    try:
        payload = json.loads(body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return body
    if not isinstance(payload, dict):
        return body

    model_name = payload.get("model") or candidate.get("model_name")
    if not model_name:
        raise ValueError("OpenRouter target requires a model_name.")

    transformed = {
        "model": model_name,
        "messages": [{"role": "user", "content": payload.get("prompt", "")}],
        "stream": bool(payload.get("stream", False)),
    }
    if payload.get("temperature") is not None:
        transformed["temperature"] = payload.get("temperature")
    if payload.get("n_predict") is not None:
        transformed["max_tokens"] = payload.get("n_predict")
    if payload.get("stop"):
        transformed["stop"] = payload.get("stop")
    return json.dumps(transformed).encode("utf-8")


def _transform_llama_completion_body(body: bytes, candidate: dict, *, mode: str) -> bytes:
    if not body:
        return body
    try:
        payload = json.loads(body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return body
    if not isinstance(payload, dict):
        return body

    model_name = payload.get("model") or candidate.get("model_name")

    if mode == "openai_completion":
        transformed = {
            "prompt": payload.get("prompt", ""),
            "stream": bool(payload.get("stream", False)),
        }
        if model_name:
            transformed["model"] = model_name
        if payload.get("temperature") is not None:
            transformed["temperature"] = payload.get("temperature")
        if payload.get("n_predict") is not None:
            transformed["max_tokens"] = payload.get("n_predict")
        if payload.get("stop"):
            transformed["stop"] = payload.get("stop")
        return json.dumps(transformed).encode("utf-8")

    transformed = {
        "messages": [{"role": "user", "content": payload.get("prompt", "")}],
        "stream": bool(payload.get("stream", False)),
    }
    if model_name:
        transformed["model"] = model_name
    if payload.get("temperature") is not None:
        transformed["temperature"] = payload.get("temperature")
    if payload.get("n_predict") is not None:
        transformed["max_tokens"] = payload.get("n_predict")
    if payload.get("stop"):
        transformed["stop"] = payload.get("stop")
    return json.dumps(transformed).encode("utf-8")


def _request_wants_stream(path: str, body: bytes) -> bool:
    if path not in {"/completion", "/v1/chat/completions"} or not body:
        return False
    try:
        payload = json.loads(body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return False
    return isinstance(payload, dict) and bool(payload.get("stream"))


def _extract_stream_error_message(chunk: bytes) -> str | None:
    try:
        text = chunk.decode("utf-8", "ignore")
    except Exception:
        return None

    events = re.split(r"\r?\n\r?\n", text)
    for raw_event in events:
        if not raw_event.strip():
            continue
        data_lines = []
        for line in raw_event.splitlines():
            if not line.startswith("data:"):
                continue
            remainder = line[5:]
            data_lines.append(remainder[1:] if remainder.startswith(" ") else remainder)
        if not data_lines:
            continue
        payload = "\n".join(data_lines).strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            obj = json.loads(payload)
        except json.JSONDecodeError:
            continue

        if isinstance(obj, dict):
            error_payload = obj.get("error")
            if isinstance(error_payload, str) and error_payload.strip():
                return error_payload.strip()
            if isinstance(error_payload, dict):
                for key in ("message", "detail", "error"):
                    candidate = error_payload.get(key)
                    if isinstance(candidate, str) and candidate.strip():
                        return candidate.strip()
            if str(obj.get("type") or "").strip().lower() == "error":
                for key in ("message", "detail"):
                    candidate = obj.get(key)
                    if isinstance(candidate, str) and candidate.strip():
                        return candidate.strip()

    return None


def _should_try_next_candidate(
    *,
    provider: str,
    llama_mode: str | None,
    status_code: int,
) -> bool:
    if status_code in {502, 503, 504}:
        return True

    if provider in {"openrouter", "openai", "anthropic", "copilot"} and status_code in {400, 401, 403, 429, 431}:
        return True

    if provider == "llama" and llama_mode in {"openai_chat", "openai_completion"} and status_code in {400, 401, 403, 429, 431}:
        return True

    return False


async def _proxy_request(
    path: str,
    request: Request,
    timeout: float,
    candidates: list[dict],
) -> Response:
    """Forward the request across a list of candidate targets with fallback logic."""
    body = await request.body()
    headers = _safe_headers(dict(request.headers))

    wants_stream = _request_wants_stream(path, body)
    last_response: httpx.Response | None = None

    for idx, candidate in enumerate(candidates):
        base = _normalize_runtime_base(candidate["base"])
        via_anonymizer = bool(candidate.get("via_anonymizer"))
        anonymizer_url = candidate.get("anonymizer_url")
        api_key = candidate.get("api_key")
        provider = (candidate.get("provider") or "llama").lower()
        timeout_sec = float(candidate.get("timeout_sec") or timeout)
        max_attempts = int(candidate.get("max_attempts") or 2)
        llama_mode = _llama_provider_mode(base) if provider == "llama" else None

        target_path = path
        if path == "/completion" and provider in {"openai", "anthropic"}:
            target_path = "/v1/completions"
        elif path == "/completion" and provider == "llama":
            if llama_mode == "openai_chat":
                target_path = "/v1/chat/completions"
            elif llama_mode == "openai_completion":
                target_path = "/v1/completions"

        # Build target URL and headers
        target_url = (
            _build_openrouter_url(base, path)
            if provider == "openrouter"
            else _build_llama_url(base, path) if provider == "llama" else base.rstrip("/") + target_path
        )
        outbound_headers = dict(headers)
        outbound_headers.pop("content-length", None)
        if provider == "copilot":
            bridge_secret = candidate.get("bridge_secret")
            if not bridge_secret:
                return Response(
                    content=b"Copilot host bridge is not configured.",
                    status_code=503,
                    media_type="text/plain",
                )
            outbound_headers["authorization"] = f"Bearer {bridge_secret}"
        elif api_key:
            outbound_headers["authorization"] = f"Bearer {api_key}"
        request_body = body
        if provider == "openrouter" and path == "/completion":
            try:
                request_body = _transform_openrouter_completion_body(body, candidate)
            except ValueError as exc:
                return Response(
                    content=str(exc).encode("utf-8"),
                    status_code=400,
                    media_type="text/plain",
                )
        elif provider == "llama" and path == "/completion" and llama_mode in {"openai_chat", "openai_completion"}:
            try:
                request_body = _transform_llama_completion_body(body, candidate, mode=llama_mode)
            except ValueError as exc:
                return Response(
                    content=str(exc).encode("utf-8"),
                    status_code=400,
                    media_type="text/plain",
                )

        url_to_call = target_url
        if via_anonymizer and anonymizer_url:
            proxy_path = urlsplit(target_url).path or target_path
            url_to_call = anonymizer_url.rstrip("/") + "/" + proxy_path.lstrip("/")
            outbound_headers["x-target-url"] = target_url

        for attempt in range(1, max_attempts + 1):
            try:
                if wants_stream:
                    client = httpx.AsyncClient(timeout=timeout_sec)
                    req = client.build_request(
                        request.method,
                        url_to_call,
                        content=request_body,
                        params=request.query_params,
                        headers=outbound_headers,
                    )
                    resp = await client.send(req, stream=True)
                    last_response = resp

                    if _should_try_next_candidate(
                        provider=provider,
                        llama_mode=llama_mode,
                        status_code=resp.status_code,
                    ):
                        if attempt < max_attempts:
                            await resp.aclose()
                            await client.aclose()
                            await asyncio.sleep(0.4 * attempt)
                            continue
                        detail = await resp.aread()
                        await resp.aclose()
                        await client.aclose()
                        last_response = Response(
                            content=detail or b"upstream unavailable",
                            status_code=resp.status_code,
                        )
                        break

                    if _should_try_next_candidate(
                        provider=provider,
                        llama_mode=llama_mode,
                        status_code=resp.status_code,
                    ):
                        detail = await resp.aread()
                        await resp.aclose()
                        await client.aclose()
                        last_response = Response(content=detail, status_code=resp.status_code)
                        break

                    filtered_headers = {
                        k: v
                        for k, v in resp.headers.items()
                        if k.lower() in {"content-type", "cache-control"}
                    }

                    upstream_iter = resp.aiter_bytes()
                    first_chunk = b""
                    error_message = None
                    async for chunk in upstream_iter:
                        if not chunk:
                            continue
                        first_chunk = chunk
                        error_message = _extract_stream_error_message(chunk)
                        break

                    if error_message and _should_try_next_candidate(
                        provider=provider,
                        llama_mode=llama_mode,
                        status_code=401,
                    ):
                        await resp.aclose()
                        await client.aclose()
                        last_response = Response(
                            content=first_chunk,
                            status_code=200,
                            media_type=resp.headers.get("content-type"),
                        )
                        break

                    async def iter_upstream():
                        try:
                            if first_chunk:
                                yield first_chunk
                            async for chunk in upstream_iter:
                                if chunk:
                                    yield chunk
                        finally:
                            await resp.aclose()
                            await client.aclose()

                    return StreamingResponse(
                        iter_upstream(),
                        status_code=resp.status_code,
                        headers=filtered_headers,
                        media_type=resp.headers.get("content-type"),
                    )

                async with httpx.AsyncClient(timeout=timeout_sec) as client:
                    resp = await client.request(
                        request.method,
                        url_to_call,
                        content=request_body,
                        params=request.query_params,
                        headers=outbound_headers,
                    )

                last_response = resp

                if _should_try_next_candidate(
                    provider=provider,
                    llama_mode=llama_mode,
                    status_code=resp.status_code,
                ):
                    # Retry same target before falling back to next candidate
                    if attempt < max_attempts:
                        await asyncio.sleep(0.4 * attempt)
                        continue
                    break

                filtered_headers = {
                    k: v
                    for k, v in resp.headers.items()
                    if k.lower() in {"content-type", "content-length"}
                }
                return Response(
                    content=resp.content,
                    status_code=resp.status_code,
                    headers=filtered_headers,
                )
            except (httpx.TimeoutException, httpx.TransportError):
                # Retry same target before moving to next candidate
                if attempt < max_attempts:
                    await asyncio.sleep(0.4 * attempt)
                    continue
                break

        # try next candidate
        continue

    # If we reach here, all attempts failed
    status = last_response.status_code if last_response else 502
    if isinstance(last_response, Response):
        content = last_response.body
    else:
        content = (
            last_response.content if last_response else b"upstream unavailable"
        )
    return Response(content=content, status_code=status, media_type="text/plain")


import time

_cache = {}
_cache_locks = {}
_CACHE_TTL = 5.0


def _get_cached_dynamic_targets(route_kind: str, now: float):
    cached = _cache.get(route_kind)
    if not cached:
        return None

    cached_time, cached_data = cached
    if now - cached_time < _CACHE_TTL:
        return cached_data
    return None

def _make_app(route_kind: str) -> FastAPI:
    """Factory to build a FastAPI app bound to a specific route."""
    settings = Settings()
    upstream = (
        settings.tender_upstream if route_kind == "tender" else settings.opencode_upstream
    )
    dmz_upstream = (
        settings.tender_dmz_upstream
        if route_kind == "tender"
        else settings.opencode_dmz_upstream
    )

    async def build_candidates() -> list[dict]:
        """Compose the ordered list of upstream targets for this route."""
        now = time.time()
        cands = []

        # Try fetching dynamic config from backend
        dynamic_targets_raw = _get_cached_dynamic_targets(route_kind, now)

        if dynamic_targets_raw is None:
            cache_lock = _cache_locks.setdefault(route_kind, asyncio.Lock())
            async with cache_lock:
                now = time.time()
                dynamic_targets_raw = _get_cached_dynamic_targets(route_kind, now)

                if dynamic_targets_raw is None:
                    try:
                        # 2 second timeout to not block the gateway for too long
                        async with httpx.AsyncClient(timeout=2.0) as client:
                            resp = await client.get(
                                f"http://tw-backend:8000/api/gateway/active-targets?route={route_kind}"
                            )
                            if resp.status_code == 200:
                                dynamic_targets_raw = resp.json()
                                _cache[route_kind] = (time.time(), dynamic_targets_raw)
                    except Exception:
                        pass

        if dynamic_targets_raw:
            for t in dynamic_targets_raw:
                provider = (t.get("provider") or "").lower()
                api_key = None
                if provider == "openai":
                    api_key = settings.openai_api_key
                elif provider == "anthropic":
                    api_key = settings.anthropic_api_key
                    
                cands.append({
                    "base": t.get("base_url"),
                    "model_name": t.get("model_name"),
                    "provider": (t.get("provider") or "llama").lower(),
                    "via_anonymizer": bool(t.get("use_anonymizer")) and settings.anonymizer_url is not None,
                    "anonymizer_url": settings.anonymizer_url,
                    "api_key": (t.get("api_key") or api_key),
                    "bridge_secret": settings.copilot_cli_secret if provider == "copilot" else None,
                    "timeout_sec": max(5.0, float((t.get("timeout_ms") or 30000)) / 1000.0),
                    "max_attempts": 1 if provider == "copilot" else 2,
                })
            if cands:
                return cands

        # Fallback to env variables if no dynamic targets
        cands = [
            {"base": upstream, "via_anonymizer": False, "anonymizer_url": None, "api_key": None, "provider": "llama", "timeout_sec": settings.gateway_timeout, "max_attempts": 2}
        ]
        if dmz_upstream:
            cands.append(
                {
                    "base": dmz_upstream,
                    "via_anonymizer": settings.anonymizer_url is not None,
                    "anonymizer_url": settings.anonymizer_url,
                    "api_key": None,
                    "provider": "llama",
                    "timeout_sec": settings.gateway_timeout,
                    "max_attempts": 2,
                }
            )
        if route_kind == "tender":
            provider = (settings.tender_cloud_provider or "").lower()
            if provider == "openai" and settings.openai_api_key:
                cands.append(
                    {
                        "base": settings.openai_base_url,
                        "provider": "openai",
                        "via_anonymizer": settings.anonymizer_url is not None,
                        "anonymizer_url": settings.anonymizer_url,
                        "api_key": settings.openai_api_key,
                        "timeout_sec": settings.gateway_timeout,
                        "max_attempts": 2,
                    }
                )
            elif provider == "anthropic" and settings.anthropic_api_key:
                cands.append(
                    {
                        "base": settings.anthropic_base_url,
                        "provider": "anthropic",
                        "via_anonymizer": settings.anonymizer_url is not None,
                        "anonymizer_url": settings.anonymizer_url,
                        "api_key": settings.anthropic_api_key,
                        "timeout_sec": settings.gateway_timeout,
                        "max_attempts": 2,
                    }
                )
        return cands

    app = FastAPI(
        title=f"tw-gateway ({route_kind})",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
    )

    @app.get("/health")
    async def health():
        provider = settings.tender_cloud_provider if route_kind == "tender" else None
        cloud_base = None
        if route_kind == "tender":
            if (provider or "").lower() == "openai" and settings.openai_api_key:
                cloud_base = settings.openai_base_url
            elif (provider or "").lower() == "anthropic" and settings.anthropic_api_key:
                cloud_base = settings.anthropic_base_url
        cands = await build_candidates()
        
        return {
            "status": "ok",
            "route": route_kind,
            "upstream": upstream,
            "dmz_upstream": dmz_upstream,
            "anonymizer": settings.anonymizer_url,
            "cloud_provider": provider,
            "cloud_base": cloud_base,
            "dynamic_candidates": len(cands) if cands else 0,
        }

    @app.get("/v1/models")
    async def list_models(request: Request):
        return await _proxy_request(
            "/v1/models",
            request,
            settings.gateway_timeout,
            candidates=await build_candidates(),
        )

    @app.post("/completion")
    async def completion(request: Request):
        # llama.cpp completion endpoint (without /v1)
        return await _proxy_request(
            "/completion",
            request,
            settings.gateway_timeout,
            candidates=await build_candidates(),
        )

    @app.post("/v1/chat/completions")
    async def chat_completions(request: Request):
        return await _proxy_request(
            "/v1/chat/completions",
            request,
            settings.gateway_timeout,
            candidates=await build_candidates(),
        )

    return app


def create_app_tender() -> FastAPI:
    """App factory for the tender route (port 8080)."""
    return _make_app("tender")


def create_app_opencode() -> FastAPI:
    """App factory for the opencode route (port 8081)."""
    return _make_app("opencode")
