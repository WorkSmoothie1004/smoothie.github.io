#!/usr/bin/env python3
"""Smoothie Studio 를 내 PC에서 여는 작은 서버 (파이썬 기본 기능만 사용, 설치할 것 없음).

실행:  python tools/serve.py [포트] [앱 폴더]
  - 127.0.0.1 에만 연다. 같은 공유기의 다른 기기에서는 들어올 수 없다.
  - 윈도우는 .js 의 형식을 레지스트리에서 읽어 text/plain 으로 줄 때가 있고, 그러면 브라우저가
    ES 모듈을 읽지 않는다. 그래서 형식을 여기서 직접 정한다.
  - 윈도우 설치 도구(tools/windows)가 이 파일을 앱 폴더에 함께 복사해 실행 파일에서 부른다.
"""
import os
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

DEFAULT_PORT = 8790

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
}


class Handler(SimpleHTTPRequestHandler):
    def guess_type(self, path):
        return MIME.get(os.path.splitext(path)[1].lower(), 'application/octet-stream')

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        # 교차 출처 격리: 목소리·AI 확대·깊이를 여러 스레드로 돌리려면 필요하다(앱의 coi-sw.js 설명 참고)
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
        super().end_headers()

    def send_head(self):  # 앱 폴더에 함께 있는 이 서버 파일(.py)은 내주지 않는다
        if self.path.split('?', 1)[0].split('#', 1)[0].lower().endswith('.py'):
            self.send_error(404, 'not found')
            return None
        return super().send_head()

    def list_directory(self, path):  # 폴더 목록은 보여 주지 않는다
        self.send_error(404, 'not found')
        return None

    def log_message(self, fmt, *args):  # 조용히
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # 윈도우에서 주소 재사용을 켜 두면 같은 포트를 두 프로그램이 함께 열어 버린다.
    allow_reuse_address = os.name != 'nt'


def find_root(given=None):
    here = os.path.dirname(os.path.abspath(__file__))
    for folder in ([given] if given else []) + [here, os.path.dirname(here)]:
        if folder and os.path.isfile(os.path.join(folder, 'index.html')):
            return os.path.abspath(folder)
    return None


def main(argv):
    port = int(argv[1]) if len(argv) > 1 and argv[1].isdigit() else DEFAULT_PORT
    root = find_root(argv[2] if len(argv) > 2 else None)
    if not root:
        print('index.html 이 있는 앱 폴더를 찾지 못했습니다.')
        return 1
    try:
        server = Server(('127.0.0.1', port), partial(Handler, directory=root))
    except OSError as err:
        # 이미 켜져 있을 때가 대부분이다. 먼저 켜진 쪽이 그대로 일하므로 조용히 끝낸다.
        print(f'포트 {port} 를 열지 못했습니다 (이미 켜져 있을 수 있습니다): {err}')
        return 0
    print(f'Smoothie Studio: http://127.0.0.1:{server.server_address[1]}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
