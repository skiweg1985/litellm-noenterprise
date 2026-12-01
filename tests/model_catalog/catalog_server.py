"""Synthetic, switchable catalog origin for the installed-image test."""
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Catalog(BaseHTTPRequestHandler):
    def do_GET(self):
        mode = Path('/fixture/mode').read_text()
        if self.path != '/catalog.json' or mode == '404':
            self.send_error(404)
            return
        if mode == 'timeout':
            time.sleep(30)
            self.close_connection = True
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(Path('/fixture', mode).read_bytes())


if __name__ == '__main__':
    ThreadingHTTPServer(('', 8080), Catalog).serve_forever()
