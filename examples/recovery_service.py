"""Disposable local HTTP service. The first process exits once to exercise real recovery."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import threading


class Health(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path=='/health' else 404)
        self.end_headers()
        self.wfile.write(str(os.getpid()).encode())


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--marker',default='.recovery-once')
    parser.add_argument('--lifetime',type=float,default=35)
    args=parser.parse_args()
    with HTTPServer(('127.0.0.1',args.port),Health) as server:
        try:
            Path(args.marker).touch(exist_ok=False)
        except FileExistsError:
            print('Replacement service is ready',flush=True)
        else:
            timer=threading.Timer(args.lifetime,server.shutdown)
            timer.daemon=True
            timer.start()
            print('First process will exit in',args.lifetime,'seconds',flush=True)
        server.serve_forever(poll_interval=.1)
