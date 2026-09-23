import uvicorn

try:
    from .config import get_settings
except ImportError:  # Docker starts this file as the top-level module "run".
    from config import get_settings

if __name__ == "__main__":
    settings = get_settings()
    uvicorn.run("app:app", host=settings.host, port=settings.port, log_level="info")
