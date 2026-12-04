"""Start the Group F editor with the Group D and E extensions."""

import argparse
from pathlib import Path

from pretty_smd.web import AppServer, Handler

ROOT = Path(__file__).resolve().parent
API_PREFIX = "/group-f"
ASSET_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}
TOP_LEVEL = {
    "index.html", "app.css", "app.js", "camera.js", "editor.js", "visual.js",
    "extensions.css", "extensions.mjs", "pa-adapter.mjs", "renderer.js",
}


class IntegratedHandler(Handler):
    def send_header(self, keyword, value):
        if keyword == "Content-Security-Policy":
            # Permit the exact stylesheet embedded by the fixed-layout SVG renderer.
            value = value.replace("style-src 'self';", "style-src 'self' 'sha256-cshhcWDhNdyxisv59WKZWi1ewsQe0c81Pg00N5nSIbs=';")
        super().send_header(keyword, value)

    def do_GET(self):
        if not self._local():
            return
        route = self.path.split("?", 1)[0]
        if route == API_PREFIX + "/api/examples":
            self.path = "/api/examples"
            super().do_GET()
            return
        name = route.removeprefix("/") or "index.html"
        path = Path(name)
        is_module = len(path.parts) == 2 and path.parts[0] == "task1e" and path.suffix == ".mjs"
        if name not in TOP_LEVEL and name != "examples/special-elements.json" and not is_module:
            self._error(404, "Resource not found.")
            return
        file = ROOT / path
        if not file.is_file():
            self._error(404, "Resource not found.")
            return
        self._send(200, ASSET_TYPES[path.suffix], file.read_bytes())

    def do_POST(self):
        if not self.path.startswith(API_PREFIX + "/api/"):
            self._error(404, "Resource not found.")
            return
        self.path = self.path.removeprefix(API_PREFIX)
        super().do_POST()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=3000)
    args = parser.parse_args()
    with AppServer(args.port) as server:
        server.RequestHandlerClass = IntegratedHandler
        print(f"Group F integration at http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
