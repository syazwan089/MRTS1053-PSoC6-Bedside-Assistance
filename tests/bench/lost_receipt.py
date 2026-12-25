"""V5 lab relay. Forward board requests to loopback Docker, losing one receipt."""
import argparse
import csv
import http.client
import ipaddress
import json
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


class BoardRelay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Never log request bodies or headers.

    def do_GET(self):
        if self.path != "/api/v1/commands?deviceId=P6-01":
            return self.send_error(404)
        self.forward(b"")

    def do_POST(self):
        if self.path not in ("/api/v1/events", "/api/v1/telemetry", "/api/v1/command-results"):
            return self.send_error(404)
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal() or not 0 < int(length) <= 2048:
            return self.send_error(400)
        self.forward(self.rfile.read(int(length)))

    def forward(self, body):
        api = http.client.HTTPConnection("127.0.0.1", 5080, timeout=3)
        try:
            api.request(self.command, self.path, body, {"Content-Type": "application/json"})
            response = api.getresponse()
            data = response.read()
        except (OSError, http.client.HTTPException):
            return self.send_error(502)
        finally:
            api.close()
        if self.path == "/api/v1/events" and response.status == 200:
            event, receipt = json.loads(body), json.loads(data)
            if event["eventId"] == self.server.target == receipt["eventId"]:
                drop = not self.server.dropped
                self.server.dropped = True
                self.server.trace.writerow([event["eventId"], event["attempt"], event["eventUptimeMs"],
                    event["sendAttemptUptimeMs"], receipt["firstServerReceiptAt"], "dropped" if drop else "forwarded"])
                sys.stdout.flush()
                if drop:
                    self.close_connection = True
                    return
        self.send_response(response.status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        if response.status != 204:
            self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab_ip", type=ipaddress.IPv4Address)
    parser.add_argument("call_id", help="Exact target, e.g. P6-01/0123456789abcdef/2")
    args = parser.parse_args()
    if not args.lab_ip.is_private or args.lab_ip.is_loopback or args.lab_ip.is_unspecified:
        parser.error("Use the lab interface IPv4 address")
    if not re.fullmatch(r"P6-01/[0-9a-f]{16}/[1-9][0-9]{0,9}", args.call_id):
        parser.error("Use a single physical board call ID")
    with HTTPServer((str(args.lab_ip), 5080), BoardRelay) as server:
        server.target = args.call_id + "/created"
        server.dropped = False
        server.trace = csv.writer(sys.stdout, lineterminator="\n")
        server.trace.writerow(["eventId", "attempt", "eventUptimeMs", "sendAttemptUptimeMs",
                               "firstServerReceiptAt", "response"])
        sys.stdout.flush()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
