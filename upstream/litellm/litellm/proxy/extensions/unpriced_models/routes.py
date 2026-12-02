"""Register the monitoring route with its own key."""

import os
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse

from ..route_table import occupied_paths
from . import prices, requests
from .prtg import render

PATH = "/unpriced-models/prtg"
KEY = "UNPRICED_MODELS_MONITORING_API_KEY"


def require_key(x_monitoring_key: str = Header(default="")):
    expected = os.getenv(KEY, "")
    if not expected:
        raise HTTPException(503, "Unpriced model monitoring is disabled.")
    if not secrets.compare_digest(x_monitoring_key.encode(), expected.encode()):
        raise HTTPException(401, "Invalid monitoring credentials.")


def current_router():
    from litellm.proxy import proxy_server

    return proxy_server.llm_router


def error(message):
    return {"prtg": {"error": 1, "text": message}}


def register(app, router_source=current_router, request_source=None):
    if getattr(app.state, "unpriced_models_registered", False) or PATH in occupied_paths(app):
        raise RuntimeError("Unpriced model monitoring route collision.")
    app.state.unpriced_models_registered = True
    recent = request_source or requests.Requests()
    api = APIRouter(dependencies=[Depends(require_key)], tags=["Unpriced model monitoring"])

    @api.get(PATH)
    async def prtg():
        router = router_source()
        if router is None:
            return JSONResponse(error("Router is not ready."), headers={"Cache-Control": "no-store"})
        try:
            findings = prices.check(router)
        except Exception:  # noqa: BLE001 - the message must not carry deployment details
            return JSONResponse(error("Deployment check failed."), headers={"Cache-Control": "no-store"})
        try:
            counts = requests.assign(await recent.get(), findings)
        except requests.RequestCheckError:
            counts = None
        return JSONResponse(render(findings, counts), headers={"Cache-Control": "no-store"})

    app.include_router(api)
