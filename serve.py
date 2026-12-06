# 자전거 앱 로컬 서버. 블루투스는 localhost에서만 허용돼서 파일을 직접 여는 대신 이걸로 띄운다.
# 윈도우 레지스트리가 .js를 text/plain으로 잡아두면 모듈 스크립트가 막히므로 MIME을 직접 지정한다.
# 운동 기록은 data/ 폴더의 JSON 파일로 남긴다 (Claude가 읽고 계획을 고쳐줄 수 있게):
#   GET  /api/coach  → { plan, rides, body }
#   POST /api/ride   → data/rides.json 에 한 건 추가
#   POST /api/body   → data/body.json 에 몸무게 한 건 추가
import functools
import http.server
import json
import os
import sys
import threading

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, 'data')
LOCK = threading.Lock()
APPEND = {'/api/ride': 'rides.json', '/api/body': 'body.json'}


def read_json(name, default):
    try:
        with open(os.path.join(DATA, name), encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(name, value):
    os.makedirs(DATA, exist_ok=True)
    path = os.path.join(DATA, name)
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(value, f, ensure_ascii=False, indent=1)
    os.replace(path + '.tmp', path)  # 쓰다가 꺼져도 원래 파일이 깨지지 않게


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.glb': 'model/gltf-binary',
        '.wasm': 'application/wasm',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass

    def send_json(self, value, code=200):
        body = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split('?')[0] == '/api/coach':
            with LOCK:
                plan = read_json('plan.local.json', None) or read_json('plan.json', None)
                return self.send_json({'plan': plan, 'rides': read_json('rides.json', []),
                                       'body': read_json('body.json', [])})
        return super().do_GET()

    def do_POST(self):
        name = APPEND.get(self.path.split('?')[0])
        if not name:
            return self.send_json({'error': 'not found'}, 404)
        length = int(self.headers.get('Content-Length') or 0)
        if not 0 < length <= 200_000:
            return self.send_json({'error': 'bad size'}, 413)
        try:
            item = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send_json({'error': 'bad json'}, 400)
        if not isinstance(item, dict):
            return self.send_json({'error': 'expected object'}, 400)
        with LOCK:
            items = read_json(name, [])
            items.append(item)
            write_json(name, items)
        return self.send_json({'ok': True, 'count': len(items)})


if __name__ == '__main__':
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Handler, directory=ROOT))
    except OSError:
        # 다른 bat(연결 테스트 등)으로 이미 켜져 있으면 그 서버를 그대로 쓰면 된다
        print(f'  서버가 이미 켜져 있어요 (포트 {PORT}). 브라우저는 그대로 쓰면 되고, 이 창은 닫아도 돼요.')
        sys.exit(0)
    print(f'  서버 켜짐: http://localhost:{PORT}/')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
