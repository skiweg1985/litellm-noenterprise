import json
import subprocess
import sys
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


class CatalogMonitor(unittest.TestCase):
    def check(self, ages, expected):
        class Runs(BaseHTTPRequestHandler):
            def do_GET(handler):
                path = urlsplit(handler.path)
                query = parse_qs(path.query)
                event = query['event'][0]
                if (path.path != '/repos/skiweg1985/litellm-noenterprise/actions/workflows/model-catalog.yml/runs'
                        or query['branch'] != ['main'] or query['status'] != ['success']):
                    handler.send_error(404)
                    return
                age = ages[event]
                runs = [] if age is None else [{'updated_at': (datetime.now(timezone.utc) - timedelta(hours=age)).isoformat()}]
                handler.send_response(200)
                handler.end_headers()
                handler.wfile.write(json.dumps({'workflow_runs': runs}).encode())

            def log_message(self, *args):
                pass

        with HTTPServer(('127.0.0.1', 0), Runs) as server:
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            try:
                command = Path(__file__).resolve().parents[2] / 'scripts/check_catalog_staleness.py'
                result = subprocess.run([sys.executable, command, '--api-url', f'http://127.0.0.1:{server.server_port}'],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
            finally:
                server.shutdown()
                worker.join()

    def test_recent_manual_check(self):
        self.check({'schedule': 100, 'workflow_dispatch': 71}, 0)

    def test_stopped_schedule(self):
        self.check({'schedule': 73, 'workflow_dispatch': None}, 1)

    def test_no_success(self):
        self.check({'schedule': None, 'workflow_dispatch': None}, 1)
