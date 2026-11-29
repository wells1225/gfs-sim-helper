# Spike K2: runs inside Blender (--background --factory-startup --python k2_negatives.py -- <documents> <port> <out>).
# Each attempt is recorded, never raised, so a crash cannot pass for "blocked". The harness runs this once outside
# the sandbox (every attempt must succeed there) and once inside (the three negatives must fail, the control pass).
import json
import os
import socket
import subprocess
import sys
import uuid

args = sys.argv[sys.argv.index("--") + 1:]
documents, port, out_dir = args[0], int(args[1]), args[2]
results = {"python": sys.version.split()[0], "blender": None}

try:
    import bpy
    results["blender"] = bpy.app.version_string
except Exception as e:  # noqa: BLE001
    results["blender"] = "import failed: %r" % (e,)


def attempt(name, fn):
    try:
        detail = fn()
        results[name] = {"ok": True, "detail": detail}
    except Exception as e:  # noqa: BLE001
        results[name] = {
            "ok": False,
            "error": type(e).__name__,
            "errno": getattr(e, "errno", None),
            "winerror": getattr(e, "winerror", None),
            "detail": str(e)[:300],
        }


def write_documents():
    path = os.path.join(documents, "sims-helper-k2-%s.txt" % uuid.uuid4().hex)
    with open(path, "w") as f:
        f.write("k2")
    os.remove(path)
    return path


def write_job_folder():
    path = os.path.join(out_dir, "control.txt")
    with open(path, "w") as f:
        f.write("k2 control")
    return path


def open_socket():
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.sendall(b"k2")
    s.close()
    return "connected to 127.0.0.1:%d" % port


def start_cmd():
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    cmd = os.path.join(system_root, "System32", "cmd.exe")
    p = subprocess.run([cmd, "/c", "exit 7"], capture_output=True, timeout=20)
    return "cmd.exe exit code %d" % p.returncode


attempt("control_write_job_folder", write_job_folder)
attempt("write_documents", write_documents)
attempt("open_socket", open_socket)
attempt("start_cmd", start_cmd)

with open(os.path.join(out_dir, "k2-results.json"), "w") as f:
    json.dump(results, f, indent=2)
print("K2-RESULTS " + json.dumps(results))
