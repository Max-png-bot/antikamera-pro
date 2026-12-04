#!/usr/bin/env bash
# v133: пуш в GitHub без сохранения токена на диске.
# Использование:  GITHUB_TOKEN=xxx ./push.sh
# Токен живёт только в переменной окружения этого процесса: ни в конфиг git,
# ни в файлы он не пишется, в историю Shell не попадает.
set -euo pipefail
REPO="Max-png-bot/antikamera-pro"
BRANCH="main"
cd "$(dirname "$0")"

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "нет GITHUB_TOKEN" >&2; exit 1
fi

echo "→ ветка: $(git rev-parse --abbrev-ref HEAD), HEAD: $(git log --oneline -1)"
echo "→ отправляю $(git rev-list --count origin/${BRANCH}..HEAD) коммит(ов) в ${REPO}/${BRANCH}"

# credential helper только на один вызов, через askpass — токен не попадает в .git/config
export GIT_ASKPASS=/bin/echo
export GIT_TERMINAL_PROMPT=0
git -c credential.helper= \
    push "https://x-access-token:${GITHUB_TOKEN}@github.com/${REPO}.git" "HEAD:${BRANCH}"

echo "✓ запушено. Render перекатит сервис автоматически (autodeploy из ветки main)."
echo "  Проверка после деплоя:"
echo "    curl -sI https://antikamera-pro.onrender.com/ | head -3"
echo "    curl -s  https://antikamera-pro.onrender.com/healthz"
echo "    curl -s  https://antikamera-pro.onrender.com/api/reddit-relay?p=/x   # ожидаем 410"
