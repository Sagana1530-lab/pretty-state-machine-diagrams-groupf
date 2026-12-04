"""Local HTTP app serving the same Python pipeline as the CLI."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
import json
from threading import BoundedSemaphore
from socket import SHUT_WR
from time import monotonic

from .benchmark import resource
from .bridge import error_response, request_action
from .pipeline import InputError, MAX_INPUT_BYTES, load_json
from .stress import generated_case
from src.model import PA_EXAMPLES

ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.css": ("app.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/camera.js": ("camera.js", "text/javascript; charset=utf-8"),
    "/editor.js": ("editor.js", "text/javascript; charset=utf-8"),
    "/visual.js": ("visual.js", "text/javascript; charset=utf-8"),
}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
       "img-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")


class AppServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port, *, layout_timeout=5.0):
        # Socket handling includes speculative/idle browser connections and
        # static assets. It must not consume the scarce Python compute budget.
        self.connections = BoundedSemaphore(16)
        self.slots = BoundedSemaphore(4)
        self.layout_timeout = layout_timeout
        super().__init__(("127.0.0.1", port), Handler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(8)
        return connection, address

    def process_request(self, request, address):
        if not self.connections.acquire(blocking=False):
            try:
                body = b'{"diagnostics":[{"severity":"error","code":"busy","path":"","message":"Server is busy. Retry in a moment."}]}'
                request.settimeout(.2)
                request.sendall(b"HTTP/1.0 503 Service Unavailable\r\nContent-Type: application/json\r\n"
                                b"Retry-After: 1\r\nConnection: close\r\nContent-Length: "
                                + str(len(body)).encode() + b"\r\n\r\n" + body)
                request.shutdown(SHUT_WR)
                # Close gracefully even when Windows still has unread request bytes.
                deadline, remaining = monotonic() + .035, 16384
                while remaining > 0 and (wait := deadline-monotonic()) > 0:
                    request.settimeout(wait)
                    chunk = request.recv(min(4096,remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.connections.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "PrettySMD"

    def _send(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if status == 503:
            self.send_header("Retry-After", "1")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status, body):
        self._send(status, "application/json; charset=utf-8",
                   json.dumps(body, ensure_ascii=True, allow_nan=False).encode("ascii"))

    def _error(self, status, message, *, code="input-error"):
        self._json(status, {"diagnostics": [{"severity": "error", "code": code,
                                            "path": "", "message": message}]})

    def _local(self):
        port = self.server.server_address[1]
        host = self.headers.get("Host", "")
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        if host not in allowed or (origin and origin != "http://" + host):
            self._error(403, "Requests must originate from the local application.")
            return False
        return True

    def do_GET(self):
        if not self._local():
            return
        route = self.path.split("?",1)[0]
        if route == "/api/examples":
            samples = {}
            for version in ("p1", "p2"):
                samples.update({k: v for k, v in json.loads(
                    resource(f"mock-converter-{version}.json")).items() if isinstance(v, dict)})
            samples["benchmark-sparse"] = generated_case("sparse",50)
            samples["benchmark-cycles"] = generated_case("cycles",25)
            samples["benchmark-loops"] = generated_case("loops",25)
            samples.update(PA_EXAMPLES)
            samples["schema1-sample"] = {
                "schemaVersion": "1.0",
                "title": "Schema 1.0 Decision & History",
                "width": 900,
                "height": 520,
                "states": [
                    {"id": "unnamed-state", "kind": "simple", "x": 120, "y": 190, "width": 150, "height": 70},
                    {
                        "id": "processing", "kind": "composite", "name": "Processing", "x": 420, "y": 100, "width": 340, "height": 300,
                        "behaviors": [
                            {"kind": "entry", "expression": "initialize()"},
                            {"kind": "do", "expression": "performWork()"},
                            {"kind": "exit", "expression": "cleanup()"},
                            {"kind": "defer", "event": "timeout"}
                        ],
                        "regions": [{
                            "id": "region-unnamed",
                            "states": [
                                {"id": "working", "kind": "simple", "name": "Working", "x": 470, "y": 230, "width": 130, "height": 60},
                                {"id": "waiting", "kind": "simple", "name": "Waiting", "x": 620, "y": 230, "width": 110, "height": 60}
                            ],
                            "pseudostates": [{"id": "hist", "type": "deepHistory", "x": 450, "y": 260}],
                            "transitions": [
                                {"path": [{"x": 450, "y": 260}, {"x": 470, "y": 260}], "effect": "resume()"},
                                {"path": [{"x": 600, "y": 260}, {"x": 620, "y": 260}], "trigger": "wait"}
                            ]
                        }]
                    }
                ],
                "pseudostates": [
                    {"id": "init", "type": "initial", "x": 55, "y": 225},
                    {"id": "choice", "type": "choice", "x": 340, "y": 225},
                    {"id": "final", "type": "final", "x": 820, "y": 225}
                ],
                "transitions": [
                    {"path": [{"x": 64, "y": 225}, {"x": 120, "y": 225}]},
                    {"path": [{"x": 270, "y": 225}, {"x": 340, "y": 225}]},
                    {"path": [{"x": 340, "y": 225}, {"x": 420, "y": 155}], "guard": "authorized"},
                    {"path": [{"x": 340, "y": 225}, {"x": 420, "y": 340}], "guard": "not authorized"},
                    {"path": [{"x": 760, "y": 160}, {"x": 820, "y": 225}], "trigger": "complete"}
                ]
            }
            self._json(200, samples)
        elif route in ASSETS:
            filename, media = ASSETS[route]
            self._send(200, media, files("pretty_smd").joinpath("static", filename).read_bytes())
        else:
            self._error(404, "Resource not found.")

    def do_POST(self):
        if not self._local():
            return
        action = self.path.removeprefix("/api/")
        if action not in ("generate","format","validate","edit","collapse","workspace","transaction","delete-preview") or not self.path.startswith("/api/"):
            self._error(404, "Resource not found.")
            return
        if self.headers.get_content_type() != "application/json" or self.headers.get("Transfer-Encoding"):
            self._error(415, "Send a JSON request with a Content-Length header.")
            return
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 7 or int(length) > MAX_INPUT_BYTES:
            self._error(413, "Request body exceeds 1 MiB or has no valid length.")
            return
        if not self.server.slots.acquire(blocking=False):
            self._error(503, "Server is busy. Retry in a moment.", code="busy")
            return
        try:
            request = load_json(self.rfile.read(int(length)))
            result = request_action(action,request,timeout=self.server.layout_timeout,max_vertices=120,max_edges=300)
            self._json(200,result)
        except TimeoutError:
            self._error(408, "Request timed out.")
        except (ValueError, UnicodeError, RecursionError) as error:
            self._json(*error_response(error))
        finally:
            self.server.slots.release()


def serve(port=8000):
    if not 1 <= port <= 65535:
        raise InputError("Port must be from 1 to 65535.")
    with AppServer(port) as app:
        print(f"Pretty SMD is available at http://127.0.0.1:{port}", flush=True)
        try:
            app.serve_forever()
        except KeyboardInterrupt:
            pass
