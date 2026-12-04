"""Real AppServer fixture: acknowledge four accepted, idle TCP connections."""
import json
from threading import Lock, Thread

from pretty_smd.web import AppServer


class StartupServer(AppServer):
    def __init__(self):
        self.accepted = 0
        self.accepted_lock = Lock()
        super().__init__(0)

    def process_request_thread(self, request, address):
        with self.accepted_lock:
            self.accepted += 1
            if self.accepted == 4:
                print(json.dumps({"idleReady": True}), flush=True)
        super().process_request_thread(request, address)


if __name__ == "__main__":
    server = StartupServer()
    print(json.dumps({"port": server.server_port}), flush=True)
    server.serve_forever()
