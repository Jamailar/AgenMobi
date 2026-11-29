import json, os
def record(kind, payload=None):
    path = os.environ.get("FAKE_PMD_LOG")
    if path:
        with open(path, "a") as handle:
            handle.write(json.dumps({"kind": kind, "payload": payload}) + "\n")
