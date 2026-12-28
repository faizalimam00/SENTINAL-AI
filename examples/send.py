"""Send only the bundled synthetic checkout. Run python -m examples.send."""
import argparse
from getpass import getpass
import json
import os
from pathlib import Path
from uuid import uuid4

from sdk.sentinel import Sentinel


def checkout():
    events = json.loads(Path(__file__).with_name("checkout.json").read_text())["events"]
    trace = uuid4().hex
    return [{**row, "trace_id":trace} for row in events]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cloudflare", action="store_true", help="Use the hosted SentinelAI preview")
    parser.add_argument("--dry-run", action="store_true", help="Print JSON without connecting")
    args = parser.parse_args()
    rows = checkout()
    if args.dry_run:
        print(json.dumps({"events":rows},indent=2))
    else:
        origin = "https://sentinal-ai.faizalimam580.workers.dev" if args.cloudflare else "http://127.0.0.1:8000"
        print("Destination",origin)
        key = os.getenv("SENTINEL_KEY") or getpass("Ingestion key (hidden): ").strip()
        result = Sentinel(origin,key).send(rows)
        print("Trace",rows[0]["trace_id"],"· accepted",result["accepted"],"spans · incident IDs",result["incidents"])
        print("Open",origin+"/#alert","and select SDK events.")
