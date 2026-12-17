"""Modal deployment for the CellProof engine (nexus-swarm-engine + bundled Studio UI).

Runs the same Node build as ``apps/engine/Dockerfile`` inside a single, persistent
Modal container (runs live in memory, so exactly one container must serve every
request). Fly.io (``apps/engine/fly.toml``) remains a supported alternative.

Deploy from the repository root:

    modal secret create cellproof-engine-secrets FIREWORKS_API_KEY=... ORACLE_MODAL_URL=...
    modal deploy apps/engine/modal_app.py

The public URL is ``https://<workspace>--cellproof.modal.run``.
"""

from __future__ import annotations

from pathlib import Path

import modal

APP_NAME = "cellproof-engine"

# The image is built from the whole monorepo (the engine imports @cellproof/contracts
# and serves apps/ui/dist). Resolve it from this file so `modal deploy` works from any
# cwd; inside the container this module is re-imported where the repo lives at /repo.
REPO_ROOT = Path(__file__).resolve().parents[2] if modal.is_local() else Path("/repo")

image = (
    modal.Image.from_registry("node:24-slim", add_python="3.11")
    .run_commands("corepack enable")
    .add_local_dir(
        REPO_ROOT,
        remote_path="/repo",
        copy=True,
        ignore=[
            "node_modules",
            "**/node_modules",
            ".venv",
            ".git",
            "**/dist",
            "**/.pytest_cache",
            "**/.turbo",
            ".env",
        ],
    )
    .run_commands(
        "cd /repo"
        " && CI=1 pnpm install --frozen-lockfile --config.strict-dep-builds=false"
        " && pnpm --filter @cellproof/contracts build"
        " && pnpm --filter @cellproof/engine build"
        " && pnpm --filter './apps/ui' build"
    )
    .env(
        {
            "NODE_ENV": "production",
            "PORT": "8080",
            "BENCHMARKS_DIR": "/repo/benchmarks",
            "REPLAYS_DIR": "/repo/apps/engine/replays",
            # Lock the API CORS policy to the public Modal UI origin (no wildcard).
            "CORS_ORIGIN": "https://utcmitgol--cellproof.us-east.modal.run",
        }
    )
)

app = modal.App(APP_NAME)


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("cellproof-engine-secrets")],
    # Runs are held in memory: keep exactly one always-warm container.
    min_containers=1,
    max_containers=1,
    scaledown_window=3600,
    timeout=600,
    cpu=1.0,
    memory=1024,
)
@modal.concurrent(max_inputs=100)
@modal.web_server(8080, startup_timeout=60, label="cellproof")
def web() -> None:
    import subprocess

    # server.ts binds 0.0.0.0:$PORT (8080), which is what @modal.web_server proxies to.
    subprocess.Popen(["node", "/repo/apps/engine/dist/server.js"], cwd="/repo")
