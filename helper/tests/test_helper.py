"""Tests for pulse-helper. No root, no systemd, no docker: fake binaries in a temporary folder.

    python3 -m unittest discover -s helper/tests
"""

import contextlib
import importlib.machinery
import importlib.util
import io
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

HELPER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load():
    loader = importlib.machinery.SourceFileLoader("pulse_helper", os.path.join(HELPER, "pulse-helper"))
    spec = importlib.util.spec_from_loader("pulse_helper", loader)
    module = importlib.util.module_from_spec(spec)
    previous, sys.dont_write_bytecode = sys.dont_write_bytecode, True
    try:
        loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = previous
    return module


ph = load()

with open(os.path.join(HELPER, "protocol-examples.json"), encoding="utf-8") as handle:
    EXAMPLES = json.load(handle)

KEY = bytes.fromhex(EXAMPLES["key"])

# Stands in for systemctl and docker. It reads and writes state.json beside itself.
FAKE = """#!%s
import json, os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
program = os.path.basename(__file__)
with open(os.path.join(here, "calls.log"), "a") as log:
    log.write(json.dumps({"program": program, "args": sys.argv[1:], "env": sorted(os.environ)}) + "\\n")
with open(os.path.join(here, "state.json")) as handle:
    state = json.load(handle)
target = sys.argv[-1]
service = state.get(target)
if sys.argv[1] == "restart":
    time.sleep(service.get("sleep", 0))
    service["restarted"] = True
    with open(os.path.join(here, "state.json"), "w") as handle:
        json.dump(state, handle)
    sys.exit(service.get("exit", 0))
if service is None:
    if program == "docker":
        sys.stderr.write("Error: No such container: " + target + "\\n")
        sys.exit(1)
    print("LoadState=not-found\\nActiveState=inactive")
    sys.exit(0)
looks = service["after"] if service.get("restarted") else [service.get("before", "up")]
look = looks[0]
if len(looks) > 1:
    service["after"] = looks[1:]
    with open(os.path.join(here, "state.json"), "w") as handle:
        json.dump(state, handle)
run = "2" if look == "again" else "1"
if program == "docker":
    status = {"up": "running", "again": "running", "down": "exited"}[look]
    print("|".join(["/" + service.get("name", target), status, "false", "false",
                    "2026-01-01T00:00:0%%s.5Z" %% run, "0"]))
else:
    active = {"up": "active", "again": "active", "down": "failed"}[look]
    print("LoadState=loaded\\nActiveState=" + active + "\\nActiveEnterTimestamp=@1767225600")
    print("ExecMainStartTimestampMonotonic=" + run + "\\nMainPID=" + run + "\\nNRestarts=0")
""" % sys.executable

LIST = "# test list\nnginx.service\ndocker:plex\ndocker:nextcloud critical\n"


class Machine(unittest.TestCase):
    """A temporary machine: files, fake binaries, a restarter on a real socket, serve on loopback."""

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        # A fake command that outlives its test may still write here.
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.paths = ph.Paths(self.folder, os.path.join(self.folder, "r.sock"))
        self.write(self.paths.services, LIST, 0o644)
        self.write(self.paths.key, KEY.hex() + "\n", 0o640)
        for name in ("systemctl", "docker"):
            self.write(os.path.join(self.folder, name), FAKE, 0o755)
        self.state({name: {"after": ["up"]} for name in ("nginx.service", "plex", "nextcloud")})
        self.logs = io.StringIO()
        redirect = contextlib.redirect_stderr(self.logs)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)
        self.seen = []

    def write(self, path, text, mode):
        with open(path, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        os.chmod(path, mode)

    def state(self, value):
        self.write(os.path.join(self.folder, "state.json"), json.dumps(value), 0o600)

    def calls(self):
        try:
            with open(os.path.join(self.folder, "calls.log")) as handle:
                return [json.loads(line) for line in handle]
        except FileNotFoundError:
            return []

    def restarts(self):
        return [c for c in self.calls() if c["args"][0] == "restart"]

    def commands(self, **options):
        return ph.Commands(os.path.join(self.folder, "systemctl"), os.path.join(self.folder, "docker"), **options)

    def serve(self, server):
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def start(self, commands=None, settle=0.01, allowed=None, deadline=5.0, gate=None):
        services = ph.ServiceList(self.paths.services, os.getuid())
        self.restarter = ph.Restarter(services, commands or self.commands(), settle=settle)
        self.root = self.serve(ph.RestarterServer(
            self.paths.socket, self.restarter, allowed or {os.getuid()}))
        self.app = ph.App(KEY, "host-a", ph.RestarterClient(self.paths.socket), slow_delay=0)
        self.http = self.serve(ph.HTTPServer(("127.0.0.1", 0), self.app, gate or ph.Gate(), deadline))
        self.port = self.http.server_address[1]

    def raw(self, data, timeout=5):
        with socket.create_connection(("127.0.0.1", self.port), timeout=timeout) as connection:
            connection.sendall(data)
            return self.receive(connection)

    def receive(self, connection):
        answer = b""
        try:
            while True:
                chunk = connection.recv(65536)
                if not chunk:
                    break
                answer += chunk
        except ConnectionResetError:
            pass
        self.seen.append(answer)
        if not answer:
            return None, None
        head, _, body = answer.partition(b"\r\n\r\n")
        return int(head.split()[1]), json.loads(body)

    def build(self, method, path, body=b"", key=KEY, when=None, nonce=None, sent=None, drop=(), extra=()):
        """A signed request. `sent` replaces what goes out after signing: (method, path, body)."""
        when = str(int(time.time()) if when is None else when)
        nonce = nonce or secrets.token_hex(16)
        signature = ph.sign_request(key, method, path, when, nonce, body)
        method, path, body = sent or (method, path, body)
        headers = {"Pulse-Time": when, "Pulse-Nonce": nonce, "Pulse-Signature": signature,
                   "Content-Length": str(len(body))}
        lines = ["%s %s HTTP/1.1" % (method, path), "Host: host-a"]
        lines += ["%s: %s" % item for item in headers.items() if item[0] not in drop]
        lines += list(extra)
        return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body, nonce

    def ask(self, method, path, body=b"", **options):
        """Returns (status, payload), after checking the answer's signature."""
        data, nonce = self.build(method, path, body, **options)
        status, envelope = self.raw(data)
        if envelope["signature"]:
            self.assertEqual(envelope["signature"], ph.sign_answer(KEY, nonce, status, envelope["payload"]))
        return status, json.loads(envelope["payload"])

    def restart(self, identifier):
        return self.ask("POST", "/v1/restart", json.dumps({"id": identifier, "session": self.app.session}).encode())

    def finished(self, job):
        until = time.monotonic() + 10
        while time.monotonic() < until:
            status, payload = self.ask("GET", "/v1/jobs/" + job)
            self.assertEqual(status, 200)
            if payload["state"] != "running":
                return payload
            time.sleep(0.02)
        self.fail("the job did not finish")


class Examples(Machine):
    def test_signatures_match_the_examples(self):
        for r in EXAMPLES["requests"]:
            self.assertEqual(ph.sign_request(KEY, r["method"], r["path"], r["time"], r["nonce"],
                                             r["body"].encode("utf-8")), r["signature"])
        for a in EXAMPLES["answers"]:
            self.assertEqual(ph.sign_answer(KEY, a["nonce"], a["status"], a["payload"]), a["signature"])

    def test_example_requests_are_accepted(self):
        self.start()
        outcomes = []
        for r in EXAMPLES["requests"]:
            app = ph.App(KEY, "host-a", self.app.restarter, clock=lambda: int(r["time"]))
            app.session = "ffeeddccbbaa99887766554433221100"  # the one in the examples
            headers = {"pulse-time": r["time"], "pulse-nonce": r["nonce"], "pulse-signature": r["signature"]}
            reply = app.handle("192.0.2.1", r["method"], r["path"], headers, r["body"].encode("utf-8"))
            outcomes.append(reply.status)
        self.assertEqual(outcomes, [200, 200, 403])


class Requests(Machine):
    def setUp(self):
        super().setUp()
        self.start()

    def test_list(self):
        status, payload = self.ask("GET", "/v1/services")
        self.assertEqual(status, 200)
        self.assertEqual(payload["machine"], "host-a")
        self.assertEqual(payload["services"][0], {
            "id": "nginx.service", "name": "nginx", "kind": "systemd", "state": "running",
            "since": 1767225600, "critical": False})
        self.assertEqual(payload["services"][2]["critical"], True)
        self.assertEqual(payload["services"][1]["since"], 1767225601)
        self.assertEqual(self.restarts(), [])

    def assert_key_refused(self, **options):
        data, _ = self.build(options.pop("method", "POST"), "/v1/restart", self.body("docker:plex"), **options)
        status, envelope = self.raw(data)
        self.assertEqual((status, envelope), (401, {"payload": '{"error":"signature"}', "signature": ""}))
        self.assertEqual(self.calls(), [])

    def test_wrong_key(self):
        self.assert_key_refused(key=bytes(32))

    def test_tampered(self):
        body = self.body("docker:plex")
        for sent in (("POST", "/v1/restart", self.body("nginx.service")),
                     ("POST", "/v1/restart?x=1", body), ("PUT", "/v1/restart", body)):
            self.assert_key_refused(sent=sent)

    def test_missing_or_repeated_headers(self):
        for name in ("Pulse-Time", "Pulse-Nonce", "Pulse-Signature"):
            self.assert_key_refused(drop=(name,))
        data, _ = self.build("GET", "/v1/services", extra=("Pulse-Nonce: " + "0" * 32,))
        self.assertEqual(self.raw(data)[0], 400)

    def test_stale_and_future_time(self):
        for off in (-90, 90):
            status, payload = self.ask("GET", "/v1/services", when=int(time.time()) + off)
            self.assertEqual((status, payload["error"]), (401, "clock"))
            self.assertAlmostEqual(payload["time"], time.time(), delta=3)

    def body(self, identifier):
        return json.dumps({"id": identifier, "session": self.app.session}).encode()

    def test_a_captured_restart_is_useless_after_the_helper_restarts(self):
        captured = self.build("POST", "/v1/restart", self.body("docker:plex"))[0]
        self.app.session = "0" * 32  # what a new start does
        self.app.nonces = ph.Nonces()
        status, envelope = self.raw(captured)
        self.assertEqual((status, json.loads(envelope["payload"])["error"]), (409, "stale"))
        self.assertNotEqual(envelope["signature"], "")

    def test_setting_the_clock_back_does_not_make_an_old_request_new(self):
        nonces = ph.Nonces()
        self.assertEqual(nonces.add("a", 1000, 0), "new")
        self.assertEqual(nonces.add("b", 1300, ph.NONCE_TTL + 1), "new")  # "a" is forgotten here
        self.assertEqual(nonces.add("a", 1000, ph.NONCE_TTL + 2), "replay")
        self.assertEqual(nonces.add("c", 1001, ph.NONCE_TTL + 3), "new")

    def test_a_hostile_header_costs_no_time(self):
        started = time.monotonic()
        self.assertEqual(self.raw(b"GET / HTTP/1.1\r\na:" + b" " * 8000 + b"\x00\r\n\r\n")[0], 400)
        self.assertLess(time.monotonic() - started, 0.5)

    def test_replay(self):
        data, _ = self.build("POST", "/v1/restart", self.body("docker:plex"))
        self.assertEqual(self.raw(data)[0], 200)
        status, envelope = self.raw(data)
        self.assertEqual((status, json.loads(envelope["payload"])["error"]), (401, "replay"))

    def test_a_full_nonce_cache_refuses_and_keeps_old_nonces(self):
        nonces = ph.Nonces(limit=2)
        self.assertEqual([nonces.add(n, 10, 0) for n in "abca"], ["new", "new", "full", "replay"])
        self.assertEqual(nonces.add("c", 11, ph.NONCE_TTL + 1), "new")

    def test_oversized_and_unreadable_requests(self):
        head = b"POST /v1/restart HTTP/1.1\r\nContent-Length: 4097\r\n\r\n"
        self.assertEqual(self.raw(head)[0], 400)  # answered without waiting for the body
        self.assertEqual(self.raw(b"GET /v1/services HTTP/1.1\r\nX: " + b"a" * 9000)[0], 400)
        self.assertEqual(self.raw(b"POST /v1/restart HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n")[0], 400)
        self.assertEqual(self.raw(b"GET /v1/services HTTP/1.1\r\nContent-Length: -1\r\n\r\n")[0], 400)
        self.assertEqual(self.raw(b"nonsense\r\n\r\n")[0], 400)

    def test_bad_body_path_and_job(self):
        for body in (b"", b"[]", b'{"id":1}', b'{"id":"nginx.service"}', b'{"id":"nginx.service","session":1}', b"\xff", b"[" * 4000):
            self.assertEqual(self.ask("POST", "/v1/restart", body)[0], 400, body)
        self.assertEqual(self.ask("GET", "/v1/nothing")[0], 404)
        self.assertEqual(self.ask("GET", "/v1/jobs/" + "0" * 32)[0], 404)
        self.assertEqual(self.restarts(), [])

    def test_repeated_bad_signatures_slow_only_bad_requests(self):
        data, _ = self.build("GET", "/v1/services", key=bytes(32))
        statuses = [self.raw(data)[0] for _ in range(ph.FAILURE_LIMIT + 2)]
        self.assertEqual(statuses, [401] * ph.FAILURE_LIMIT + [429, 429])
        self.assertEqual(self.ask("GET", "/v1/services")[0], 200)
        self.assertEqual(self.app.handle("192.0.2.9", "GET", "/v1/services", {}, b"").status, 401)

    def test_failure_table_is_bounded(self):
        failures = ph.Failures()
        for number in range(ph.MAX_FAILURE_ADDRESSES + 10):
            failures.add(str(number), 0)
        self.assertEqual(len(failures._by_address), ph.MAX_FAILURE_ADDRESSES)

    def test_job_table_is_bounded_and_expires(self):
        jobs = ph.Jobs(limit=10)
        running = [jobs.reserve(0) for _ in range(ph.MAX_RUNNING)]
        self.assertIsNone(jobs.reserve(0))
        for job in running:
            jobs.finish(job, True, "", 0)
        for _ in range(5):
            jobs.finish(jobs.reserve(1), True, "", 1)
        self.assertEqual(len(jobs._jobs), 10)
        self.assertIsNone(jobs.get(running[-1], ph.JOB_TTL + 1))

    def test_restart_succeeds_and_is_audited(self):
        status, payload = self.restart("docker:plex")
        self.assertEqual(status, 200)
        self.assertEqual(self.finished(payload["job"]), {"state": "succeeded"})
        self.assertEqual(self.restarts()[0]["args"], ["restart", "--", "plex"])
        for call in self.calls():
            self.assertLessEqual(set(call["env"]), set(ph.Commands.ENVIRONMENT) | {"LC_CTYPE"})
        self.assertIn("restart finished peer=127.0.0.1 entry=docker:plex result=succeeded", self.logs.getvalue())

    def test_systemd_restart(self):
        job = self.restart("nginx.service")[1]["job"]
        self.assertEqual(self.finished(job), {"state": "succeeded"})
        self.assertEqual(self.restarts()[0]["args"], ["restart", "--", "nginx.service"])

    def test_dies_after_starting(self):
        for name, identifier in (("plex", "docker:plex"), ("nginx.service", "nginx.service")):
            for after in (["up", "down"], ["up", "again"]):
                self.state({name: {"after": after}})
                result = self.finished(self.restart(identifier)[1]["job"])
                self.assertEqual(result["state"], "failed", (identifier, after))

    def test_command_fails(self):
        self.state({"plex": {"after": ["up"], "exit": 7}})
        result = self.finished(self.restart("docker:plex")[1]["job"])
        self.assertIn("exit status 7", result["message"])

    def test_container_matched_only_by_id_prefix_is_not_restarted(self):
        self.state({"plex": {"after": ["up"], "name": "something-else"}})
        self.assertEqual(self.ask("GET", "/v1/services")[1]["services"][1]["state"], "missing")
        self.assertEqual(self.finished(self.restart("docker:plex")[1]["job"])["state"], "failed")
        self.assertEqual(self.restarts(), [])

    def test_missing(self):
        self.state({})
        states = [s["state"] for s in self.ask("GET", "/v1/services")[1]["services"]]
        self.assertEqual(states, ["missing"] * 3)

    def test_hostile_and_unlisted_names(self):
        names = ["-H", "../x", "a.service;reboot", "docker:-v", "*.service", "", "docker:", "other.service",
                 "nginx", "nginx.service\n", "nginx.service\r\n", " nginx.service", "docker:plex ",
                 "docker:pl\u0435x", "ng\u0456nx.service", "docker:plex\x00", "pulse-helper.service", "x" * 1000]
        for name in names:
            status, payload = self.restart(name)
            self.assertEqual((status, payload["error"]), (403, "not-listed"), repr(name))
        self.assertEqual(self.calls(), [])

    def test_removed_between_request_and_restart(self):
        self.assertEqual(self.ask("GET", "/v1/services")[0], 200)
        self.write(self.paths.services, "nginx.service\n", 0o644)
        self.assertEqual(self.restart("docker:plex")[0], 403)
        self.assertEqual(self.restarts(), [])

    def test_bad_list_ownership_or_mode(self):
        for mode in (0o664, 0o646):
            os.chmod(self.paths.services, mode)
            self.assertEqual(self.ask("GET", "/v1/services")[0], 500)
            self.assertEqual(self.restart("docker:plex")[0], 500)
        os.chmod(self.paths.services, 0o644)
        os.chmod(self.folder, 0o777)
        self.assertEqual(self.restart("docker:plex")[0], 500)
        os.chmod(self.folder, 0o700)
        self.restarter.services.owner = os.getuid() + 1
        self.assertEqual(self.restart("docker:plex")[0], 500)
        self.restarter.services.owner = os.getuid()
        os.rename(self.paths.services, self.paths.services + ".real")
        os.symlink(self.paths.services + ".real", self.paths.services)
        self.assertEqual(self.restart("docker:plex")[0], 500)
        self.assertEqual(self.calls(), [])

    def test_two_restarts_at_once(self):
        self.state({"plex": {"after": ["up"], "sleep": 0.5}})
        answers = []
        threads = [threading.Thread(target=lambda: answers.append(self.restart("docker:plex"))) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(a[0] for a in answers), [200, 409])
        self.assertIn("plex is already restarting", [a[1].get("message") for a in answers])
        job = next(a[1]["job"] for a in answers if a[0] == 200)
        self.assertEqual(self.finished(job), {"state": "succeeded"})
        self.assertEqual(len(self.restarts()), 1)
        self.assertEqual(self.restart("docker:plex")[0], 200)  # free again

    def test_the_key_is_in_no_log_and_no_answer(self):
        self.finished(self.restart("docker:plex")[1]["job"])
        self.restart("-H")
        self.ask("GET", "/v1/services", key=bytes(32))
        self.write(self.paths.services, LIST, 0o666)
        self.ask("GET", "/v1/services")
        everything = b"".join(self.seen) + self.logs.getvalue().encode()
        self.assertNotIn(KEY.hex().encode(), everything)
        self.assertNotIn(KEY, everything)

    def test_names_cannot_forge_log_lines(self):
        self.restart("x\naudit: restart finished result=succeeded")
        self.assertNotIn("\naudit: restart finished", self.logs.getvalue())


class Slow(Machine):
    def test_partial_requests_are_cut_off(self):
        self.start(deadline=0.4)
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as connection:
            started = time.monotonic()
            try:
                for byte in b"GET /v1/services HTTP/1.1\r\n" * 3:  # one byte at a time
                    connection.sendall(bytes([byte]))
                    time.sleep(0.05)
            except OSError:
                pass
            self.assertLess(time.monotonic() - started, 3)
            self.assertEqual(self.receive(connection), (None, None))

    def test_one_address_cannot_take_every_thread(self):
        self.start(deadline=2, gate=ph.Gate(total=4, per_address=2))
        held = [socket.create_connection(("127.0.0.1", self.port), timeout=5) for _ in range(2)]
        time.sleep(0.2)
        with socket.create_connection(("127.0.0.1", self.port), timeout=1) as third:
            self.assertEqual(self.receive(third), (None, None))  # closed at once
        for connection in held:
            connection.close()
        time.sleep(0.2)
        self.assertEqual(self.ask("GET", "/v1/services")[0], 200)

    def test_command_timeout(self):
        self.start(commands=self.commands(restart_timeout=0.3))
        self.state({"plex": {"after": ["up"], "sleep": 5}})
        result = self.finished(self.restart("docker:plex")[1]["job"])
        self.assertIn("did not finish", result["message"])

    def test_status_timeout_and_missing_binary(self):
        entry = ph.Entry("docker:plex", False)
        missing = ph.Commands("/nonexistent/systemctl", "/nonexistent/docker")
        self.assertEqual(missing.status(entry).state, "unknown")
        self.assertIn("could not be run", missing.restart(entry))
        self.assertEqual(self.commands(status_timeout=0.001).status(entry).state, "unknown")


class Compromised(Machine):
    """serve is not trusted: whatever it says to the socket, only listed services are restarted."""

    def setUp(self):
        super().setUp()
        self.start()

    def send(self, data):
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(10)
            connection.connect(self.paths.socket)
            try:
                connection.sendall(data)
                connection.shutdown(socket.SHUT_WR)
                return connection.makefile("rb").read()
            except OSError:
                return b""

    def test_garbage(self):
        messages = [
            b"", b"\n", b"garbage\n", b"\xff\xfe\n", b"[]\n", b"null\n", b"a" * 5000, b"[" * 1000 + b"\n",
            b'{"op":"shell","id":"nginx.service"}\n', b'{"op":"restart"}\n',
            b'{"op":"restart","id":["nginx.service"],"peer":""}\n',
            b'{"op":"restart","id":"nginx.service","peer":"","command":"reboot"}\n',
            b'{"op":"restart","id":"evil.service","peer":"x\\ny"}\n',
            b'{"op":"restart","id":"-H","peer":"127.0.0.1"}\n',
            b'{"op":"restart","id":"a.service;reboot","peer":"127.0.0.1"}\n',
            os.urandom(300) + b"\n",
        ]
        for message in messages:
            self.assertNotIn(b'"ok":true', self.send(message), message[:80])
        self.assertEqual(self.calls(), [])
        self.assertIn(b'"ok":true', self.send(b'{"op":"status"}\n'))

    def test_listed_restart_works_even_if_serve_hangs_up(self):
        with socket.socket(socket.AF_UNIX) as connection:
            connection.connect(self.paths.socket)
            connection.sendall(b'{"op":"restart","id":"nginx.service","peer":"nonsense"}\n')
        until = time.monotonic() + 5
        while "restart finished" not in self.logs.getvalue() and time.monotonic() < until:
            time.sleep(0.02)
        self.assertIn("finished peer=unknown entry=nginx.service result=succeeded", self.logs.getvalue())

    def test_other_users_are_refused(self):
        self.root.allowed_uids = frozenset({os.getuid() + 1})
        self.assertEqual(self.send(b'{"op":"status"}\n'), b"")
        self.assertEqual(self.calls(), [])

    def test_socket_mode(self):
        self.assertEqual(os.stat(self.paths.socket).st_mode & 0o777, 0o660)


class Files(Machine):
    def test_list_parsing(self):
        text = ("\r\n# c\r\nnginx.service\r\ndocker:plex critical\r\n\n-H\n../x\na.service;reboot\ndocker:-v\n"
                "*.service\nng\u0456nx.service\ndocker:pl\u0435x\nfoo@.service\npulse-helper.service\n"
                "pulse-helper-restarter.service\nok.service now\nnginx.service\u00a0\n")
        entries, problems = ph.parse_services(text)
        self.assertEqual(list(entries), ["nginx.service", "docker:plex"])
        self.assertTrue(entries["docker:plex"].critical)
        self.assertEqual(len(problems), 12)

    def config(self, text):
        self.write(self.paths.config, text, 0o644)
        return ph.read_config(self.paths.config)

    def test_config(self):
        good = self.config("listen=192.0.2.10:8787\r\nlisten=[2001:db8::1]:8787\r\nmachine=host-a\r\n")
        self.assertEqual(good.problems, [])
        self.assertEqual(good.listen, [("192.0.2.10", 8787), ("2001:db8::1", 8787)])
        for bad in ("machine=host-a\n", "listen=example.com:1\nmachine=host-a\n", "listen=192.0.2.10:0\nmachine=a\n",
                    "listen=192.0.2.10:8787\nmachine=a b\n", "listen=192.0.2.10:8787\nmachine=a|b\n",
                    "listen=192.0.2.10:8787\n", "listen=192.0.2.10:8787\nmachine=a\nextra=1\n"):
            self.assertTrue(self.config(bad).problems, bad)
        for wildcard in ("0.0.0.0:8787", "[::]:8787", "[::ffff:0.0.0.0]:8787"):
            text = "listen=%s\nmachine=a\n" % wildcard
            self.assertTrue(self.config(text).problems, wildcard)
            self.assertEqual(self.config(text + "allow_any_address=yes\n").problems, [])

    def test_serve_refuses_without_address_or_as_root(self):
        self.config("machine=host-a\n")
        with self.assertRaisesRegex(ph.Problem, "no listen"):
            ph.serve(self.paths)
        with mock.patch.object(ph.os, "geteuid", return_value=0):
            with self.assertRaisesRegex(ph.Problem, "root"):
                ph.serve(self.paths)

    def run_main(self, *arguments):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ph.main(list(arguments), self.paths, os.getuid())
        return code, out.getvalue()

    def test_pair(self):
        self.config("listen=127.0.0.1:8787\nlisten=[2001:db8::1]:8787\nmachine=host-a\n")
        self.assertEqual(self.run_main("pair"),
                         (0, "pulse1|host-a|http://[2001:db8::1]:8787|%s\n" % KEY.hex()))
        self.config("listen=0.0.0.0:8787\nallow_any_address=yes\nmachine=host-a\n")
        self.assertEqual(self.run_main("pair")[0], 1)
        self.assertIn("http://192.0.2.10:9|", self.run_main("pair", "--address", "192.0.2.10:9")[1])

    def test_check(self):
        self.config("listen=192.0.2.10:8787\nmachine=host-a\n")
        self.assertEqual(self.run_main("check"), (0, "ok\n"))
        os.chmod(self.paths.key, 0o644)
        self.write(self.paths.services, "-H\n", 0o644)
        code, out = self.run_main("check")
        self.assertEqual(code, 1)
        for text in ("open to others", "left out", "empty"):
            self.assertIn(text, out)
        self.write(self.paths.key, "not a key " + KEY.hex(), 0o640)
        self.assertNotIn(KEY.hex(), self.run_main("check")[1])

    def test_init_never_overwrites(self):
        os.unlink(self.paths.key)
        self.assertEqual(self.run_main("init")[0], 0)
        first = ph.read_key(self.paths.key)
        self.assertEqual(os.stat(self.paths.key).st_mode & 0o777, 0o640)
        self.assertIn("kept", self.run_main("init")[1])
        self.assertEqual(ph.read_key(self.paths.key), first)
        self.assertEqual([n for n in os.listdir(self.folder) if n.startswith("key.")], [])

    def test_installer_dry_run(self):
        for extra in ([], ["--uninstall"], ["--without-mount-sandbox", "--pair"]):
            done = subprocess.run([os.path.join(HELPER, "install.sh")] + extra,
                                  capture_output=True, text=True, timeout=30)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn("would run:", done.stdout)
        bad = subprocess.run([os.path.join(HELPER, "install.sh"), "--machine", "a\nlisten=x"],
                             capture_output=True, text=True, timeout=30)
        self.assertEqual(bad.returncode, 2)


if __name__ == "__main__":
    unittest.main()
