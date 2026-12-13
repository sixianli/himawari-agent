import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def catalog(config_path):
    config = json.load(open(config_path))
    entries = []
    for descriptor in config.get('modelDescriptors', []):
        if descriptor.get('provider') != 'magpie':
            continue
        entries.append({
            'id': descriptor['model'],
            'context_window': descriptor['contextWindow'],
            'max_output_tokens': descriptor['maxTokens'],
            'modalities': {'input': descriptor.get('input', ['text'])},
            'reasoning': bool(descriptor.get('reasoning')),
            'reasoning_levels': ['low', 'medium', 'high'] if descriptor.get('reasoning') else [],
            'tool_call': True,
        })
    return json.dumps({'object': 'list', 'data': entries}).encode()


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: magpie-catalog.py <config.json> <port>')
    body = catalog(sys.argv[1])

    class Catalog(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.rstrip('/') != '/v1/models' or not self.headers.get('authorization', '').startswith('Bearer '):
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *arguments):
            pass

    ThreadingHTTPServer(('127.0.0.1', int(sys.argv[2])), Catalog).serve_forever()


if __name__ == '__main__':
    main()
