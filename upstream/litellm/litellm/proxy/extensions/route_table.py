"""Look up the paths an application already serves, including those of included routers."""

from fastapi import routing


def registered_routes(app):
    """Return (path, methods) for every route; methods is empty for WebSockets and mounts.

    Since FastAPI 0.137, include_router() leaves a single entry without a path in
    app.routes. iter_route_contexts() resolves it to the effective routes, with all
    prefixes. FastAPI 0.136 has no such function and keeps the routes flat.
    """
    resolve = getattr(routing, "iter_route_contexts", iter)
    return [
        (path, frozenset(getattr(route, "methods", None) or ()))
        for route in resolve(app.routes)
        if (path := getattr(route, "path", None)) is not None
    ]


def occupied_paths(app):
    return {path for path, _ in registered_routes(app)}
