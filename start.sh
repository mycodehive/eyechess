#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")"
port=8765
url="http://127.0.0.1:$port/"
if curl -fsS "${url}app.mjs" | cmp -s app.mjs -; then
  xdg-open "$url"
  exit
fi
if (echo >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "포트 $port 사용 중. 기존 서비스를 종료한 후 다시 실행하세요." >&2
  exit 1
fi
python3 -m http.server "$port" --bind 127.0.0.1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for attempt in {1..30}; do
  if curl -fsS "${url}app.mjs" >/dev/null 2>&1; then break; fi
  sleep .1
done
xdg-open "$url" || echo "$url"
wait "$server"
