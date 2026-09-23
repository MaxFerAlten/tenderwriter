import json
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _compose_services() -> dict:
    completed = subprocess.run(
        ["docker", "compose", "config", "--format", "json"],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    compose = json.loads(completed.stdout)
    return compose["services"]


def test_llama_tender_uses_adaptive_unified_memory_fit() -> None:
    service = _compose_services()["llama-tender"]
    command = service["command"]
    assert len(command) == 1
    script = command[0]

    assert service["entrypoint"] == ["/bin/sh", "-c"]
    assert "unset LLAMA_ARG_N_GPU_LAYERS" in script
    assert "--fit on" in script
    assert '--fit-target "$${LLAMA_FIT_TARGET_MB}"' in script
    assert '-c "$${LLAMA_CTX_SIZE}"' in script
    assert '-np "$${LLAMA_PARALLEL}"' in script
    assert '--cache-ram "$${LLAMA_CACHE_RAM_MB}"' in script


def test_gateway_waits_for_llama_tender_healthcheck() -> None:
    services = _compose_services()

    assert "healthcheck" in services["llama-tender"]
    assert (
        services["gateway"]["depends_on"]["llama-tender"]["condition"]
        == "service_healthy"
    )
