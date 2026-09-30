import json, time, pathlib
LOG = pathlib.Path("/working_dir/c_17e7a28e08643556/container_manifest/logs/execution.jsonl")
def log(event, **kwargs):
    entry = {"ts": time.time(), "event": event, **kwargs}
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")
    return entry
