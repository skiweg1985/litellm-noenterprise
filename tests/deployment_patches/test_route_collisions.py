"""Route collision checks of the proxy extensions against the installed package; no network."""
import asyncio
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import APIRouter, FastAPI
from starlette.responses import PlainTextResponse
from starlette.routing import Match

from litellm.proxy.extensions import route_table
from litellm.proxy.extensions.chatgpt_subscriptions import routes as chatgpt
from litellm.proxy.extensions.gpt_live import routes as gpt_live
from litellm.proxy.extensions.nova_sonic import routes as nova_sonic
from litellm.proxy.extensions.realtime_translate import routes as realtime_translate
from litellm.proxy.extensions.unpriced_models import routes as unpriced_models


def register_chatgpt(app):
    chatgpt.register(app, accounts=chatgpt.Accounts([]), admin_dependency=lambda: None, watch=False)


EXTENSIONS = {
    "chatgpt_subscriptions": (register_chatgpt, chatgpt.PATHS),
    "gpt_live": (gpt_live.register, gpt_live.PATHS + gpt_live.ATTACH_PATHS),
    "nova_sonic": (nova_sonic.register, nova_sonic.PATHS),
    "realtime_translate": (realtime_translate.register, realtime_translate.PATHS),
    "unpriced_models": (unpriced_models.register, (unpriced_models.PATH,)),
}


async def http(request):
    return PlainTextResponse("taken")


async def socket(websocket):
    await websocket.close()


def add(target, path, kind):
    if kind == "http":
        target.add_api_route(path, http, methods=["GET"], response_model=None)
    elif kind == "websocket":
        target.add_api_websocket_route(path, socket)
    else:
        target.add_route(path, http, methods=["GET"])


def split(path):
    """Split "/a/b/c" into ("/a", "/b/c"); a path with one segment stays whole."""
    head, _, rest = path[1:].partition("/")
    return ("/" + head, "/" + rest) if rest else ("", path)


def direct(app, path, kind):
    add(app, path, kind)


def included(app, path, kind):
    router = APIRouter()
    add(router, path, kind)
    app.include_router(router)


def own_prefix(app, path, kind):
    prefix, rest = split(path)
    router = APIRouter(prefix=prefix)
    add(router, rest, kind)
    app.include_router(router)


def include_prefix(app, path, kind):
    prefix, rest = split(path)
    router = APIRouter()
    add(router, rest, kind)
    app.include_router(router, prefix=prefix)


def nested(app, path, kind):
    prefix, rest = split(path)
    inner, middle, outer = APIRouter(), APIRouter(), APIRouter()
    add(inner, rest, kind)
    middle.include_router(inner)
    outer.include_router(middle, prefix=prefix)
    app.include_router(outer)


def nested_late(app, path, kind):
    """The route is added after its router was included."""
    prefix, rest = split(path)
    inner, outer = APIRouter(), APIRouter()
    outer.include_router(inner, prefix=prefix)
    app.include_router(outer)
    route_table.registered_routes(app)
    add(inner, rest, kind)


REFUSED = "route already exists|route collision"
PLACEMENTS = (direct, included, own_prefix, include_prefix, nested, nested_late)


class CollisionTests(unittest.TestCase):
    def setUp(self):
        # Subscription accounts keep their registry in this directory.
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = patch.dict(os.environ, {"CHATGPT_TOKEN_DIR": folder.name})
        env.start()
        self.addCleanup(env.stop)

    def test_taken_paths_are_refused(self):
        for name, (register, paths) in EXTENSIONS.items():
            for path in paths:
                for place in PLACEMENTS:
                    for kind in ("http", "websocket", "starlette"):
                        if place is own_prefix and kind == "starlette":
                            continue  # add_route() ignores the router's own prefix.
                        with self.subTest(extension=name, path=path, place=place.__name__, kind=kind):
                            app = FastAPI()
                            place(app, path, kind)
                            with self.assertRaisesRegex(RuntimeError, REFUSED):
                                register(app)

    def test_free_paths_are_registered(self):
        for name, (register, paths) in EXTENSIONS.items():
            for place in PLACEMENTS:
                with self.subTest(extension=name, place=place.__name__):
                    app = FastAPI()
                    place(app, "/v1/unrelated", "http")
                    # Neighbours and catch-all routes are not the same path.
                    for path in paths:
                        place(app, path + "/unrelated", "http")
                    place(app, "/v1/{rest:path}", "http")
                    register(app)
                    self.assertLessEqual(set(paths), route_table.occupied_paths(app))

    def test_all_extensions_register_next_to_each_other(self):
        for order in (list(EXTENSIONS), list(reversed(EXTENSIONS))):
            app = FastAPI()
            for name in order:
                EXTENSIONS[name][0](app)
            self.assertLessEqual({p for _, paths in EXTENSIONS.values() for p in paths},
                                 route_table.occupied_paths(app))

    def test_second_registration_is_refused(self):
        for name, (register, _) in EXTENSIONS.items():
            with self.subTest(extension=name):
                app = FastAPI()
                register(app)
                with self.assertRaisesRegex(RuntimeError, REFUSED):
                    register(app)


class RouteTableTests(unittest.TestCase):
    def test_paths_carry_prefixes_and_methods(self):
        app = FastAPI(openapi_url=None)
        inner, outer = APIRouter(prefix="/c"), APIRouter()
        inner.add_api_route("/d", http, methods=["GET", "POST"], response_model=None)
        inner.add_api_websocket_route("/w", socket)
        outer.include_router(inner, prefix="/b")
        app.include_router(outer, prefix="/a")
        app.mount("/m", PlainTextResponse("mounted"))
        self.assertEqual([("/a/b/c/d", frozenset({"GET", "POST"})), ("/a/b/c/w", frozenset()), ("/m", frozenset())],
                         route_table.registered_routes(app))


async def live_sessions_websocket_endpoint(websocket):
    """Stands in for upstream's handler, which is recognized by this name."""


class GptLiveUpstreamTests(unittest.TestCase):
    OTHER = "/openai/v1/live/sessions"

    def add_upstream(self, target):
        for path in (self.OTHER, *gpt_live.PATHS):
            target.add_api_websocket_route(path, live_sessions_websocket_endpoint)

    def serving(self, app, path):
        scope = {"type": "websocket", "path": path, "headers": []}
        for route in app.routes:
            if route.matches(dict(scope))[0] is Match.FULL:
                return getattr(route, "endpoint", route)
        return None

    def assert_relay_serves(self, app):
        for path in gpt_live.PATHS:
            self.assertEqual(gpt_live.__name__, self.serving(app, path).__module__, path)

    def test_upstream_handler_registered_before(self):
        app = FastAPI()
        self.add_upstream(app)
        gpt_live.register(app)
        self.assert_relay_serves(app)
        self.assertIs(live_sessions_websocket_endpoint, self.serving(app, self.OTHER))

    def test_upstream_handler_registered_after(self):
        app = FastAPI()
        gpt_live.register(app)
        self.add_upstream(app)
        self.assert_relay_serves(app)
        self.assertIs(live_sessions_websocket_endpoint, self.serving(app, self.OTHER))

    def test_upstream_handler_in_a_router_before_is_refused(self):
        # It cannot be removed there, and it would take the paths ahead of the relay.
        app, router = FastAPI(), APIRouter()
        self.add_upstream(router)
        app.include_router(router)
        with self.assertRaisesRegex(RuntimeError, REFUSED):
            gpt_live.register(app)

    def test_upstream_handler_in_a_router_after(self):
        app, router = FastAPI(), APIRouter()
        gpt_live.register(app)
        self.add_upstream(router)
        app.include_router(router)
        self.assert_relay_serves(app)


class ProxyTests(unittest.TestCase):
    def test_proxy_registers_every_extension_once(self):
        from litellm.proxy.proxy_server import app

        self.assertTrue(app.state.chatgpt_subscriptions_registered)
        registered = route_table.registered_routes(app)
        sockets = [path for path, methods in registered if not methods]
        for name in ("gpt_live", "nova_sonic", "realtime_translate"):
            for path in EXTENSIONS[name][1]:
                self.assertEqual(1, sockets.count(path), path)
        paths = [path for path, _ in registered]
        self.assertLessEqual(set(chatgpt.PATHS), set(paths))
        self.assertEqual(1, paths.count(unpriced_models.PATH), unpriced_models.PATH)

    def test_extensions_serve_their_paths(self):
        from litellm.proxy.proxy_server import app

        for module in (gpt_live, nova_sonic, realtime_translate):
            for path in module.PATHS:
                endpoint = next(route.endpoint for route in app.routes
                                if route.matches({"type": "websocket", "path": path, "headers": []})[0] is Match.FULL)
                self.assertEqual(module.__name__, endpoint.__module__, path)

    def test_lazy_features_do_not_take_extension_paths(self):
        # The proxy adds these routes after the extensions checked for collisions.
        from litellm.proxy import _lazy_features

        app = FastAPI()

        async def load():
            for feature in _lazy_features.LAZY_FEATURES:
                await _lazy_features._force_load(app, feature)

        asyncio.run(load())
        taken = route_table.occupied_paths(app)
        self.assertIn("/v1/decisions", taken)
        for _, paths in EXTENSIONS.values():
            self.assertFalse(taken.intersection(paths))


if __name__ == "__main__":
    unittest.main()
