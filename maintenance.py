"""Create a consistent SQLite snapshot or restore a trusted snapshot to a new path."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3


def copy_database(source, destination, restore=False):
    source, destination = Path(source), Path(destination)
    if not source.is_file():
        raise FileNotFoundError(source)
    fd=os.open(destination,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    os.close(fd)
    try:
        with closing(sqlite3.connect(source.resolve().as_uri()+'?mode=ro',uri=True)) as src, \
             closing(sqlite3.connect(destination)) as out:
            if src.execute("pragma user_version").fetchone()[0]!=1:
                raise ValueError("Unknown schema")
            src.backup(out)
            if out.execute("pragma integrity_check").fetchone()[0]!='ok' or out.execute("pragma foreign_key_check").fetchone():
                raise ValueError("Failed integrity check")
            if restore:
                with out:
                    if out.execute("SELECT 1 FROM sqlite_master WHERE name='monitors'").fetchone():
                        out.execute("DELETE FROM monitors")
                    for table in ('sessions','tokens','invites'):
                        out.execute(f"delete from {table}")
    except Exception:
        destination.unlink(missing_ok=True)
        raise


if __name__=='__main__':
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('command',choices=['backup','restore'])
    args.add_argument('source')
    args.add_argument('destination')
    opts=args.parse_args()
    copy_database(opts.source,opts.destination,opts.command=='restore')
    print('Snapshot verified')
