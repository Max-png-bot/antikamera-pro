#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Вариант A: создать на Render ДВА сервиса через API.

  1) antikamera-web — статический сайт (CDN, не засыпает, не ест часы)
  2) antikamera-api — Node API только для оплаты (спит между платежами)

Нужен только Render API-ключ. Запуск:
    RENDER_API_KEY=rnd_xxx python3 tools/render_migrate.py

Скрипт идемпотентен: если сервис уже существует — не создаёт дубль.
"""
import json
import os
import sys
import urllib.error
import urllib.request

API = "https://api.render.com/v1"
KEY = os.environ.get("RENDER_API_KEY", "").strip()

REPO = "https://github.com/Max-png-bot/antikamera-pro"
BRANCH = "main"


def call(method, path, body=None):
    url = API + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", "Bearer " + KEY)
    req.add_header("Accept", "application/json")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = raw.decode("utf-8", "replace")[:400]
        return e.code, payload


def main():
    if not KEY:
        print("❌ Нет RENDER_API_KEY.")
        print("   Получить: dashboard.render.com → Account Settings → API Keys → Create")
        print("   Затем: RENDER_API_KEY=rnd_xxx python3 tools/render_migrate.py")
        sys.exit(1)

    print("=" * 62)
    print(" AntiCamera PRO → вариант A (статика на CDN + отдельный API)")
    print("=" * 62)

    # ── 1. владелец (workspace) ────────────────────────────────────────
    st, owners = call("GET", "/owners?limit=20")
    if st != 200:
        print(f"❌ Не удалось получить workspace: HTTP {st} {owners}")
        print("   Проверь, что ключ создан из нужного workspace и имеет права Read.")
        sys.exit(1)

    owner = (owners[0].get("owner") or owners[0]) if owners else None
    if not owner or not owner.get("id"):
        print("❌ Workspace не найден:", owners)
        sys.exit(1)
    oid = owner["id"]
    print(f"✓ Workspace: {owner.get('name', '?')} · {oid}")

    # ── 2. что уже есть ───────────────────────────────────────────────
    st, services = call("GET", "/services?limit=50")
    existing = {}
    if st == 200:
        for item in services:
            svc = item.get("service", item)
            existing[svc.get("name", "")] = svc
    print(f"✓ Сервисов в workspace: {len(existing)}")
    for n in existing:
        print(f"    · {n}")

    # ── 3. найти текущий рабочий сервис (оттуда берём ADMIN_KEY) ──────
    old = existing.get("antikamera-pro")
    old_id = old.get("id") if old else None
    admin_key = None
    if old_id:
        st, vars_ = call("GET", f"/services/{old_id}/env-vars?limit=50")
        if st == 200:
            for v in vars_:
                ev = v.get("envVar", v)
                if ev.get("key") == "ADMIN_KEY":
                    admin_key = ev.get("value")
        print(f"✓ Текущий сервис найден: {old_id}")
        print(f"   ADMIN_KEY: {'получен ✓' if admin_key else 'не найден (зададим свой)'}")

    STATIC_NAME = "antikamera-web"
    API_NAME = "antikamera-api"

    # ── 4. СТАТИКА ────────────────────────────────────────────────────
    if STATIC_NAME in existing:
        print(f"\n⏭  Статика «{STATIC_NAME}» уже существует — пропускаю")
        static_svc = existing[STATIC_NAME]
    else:
        print(f"\n→ Создаю статический сайт «{STATIC_NAME}» …")
        st, res = call("POST", "/services", {
            "type": "static_site",
            "name": STATIC_NAME,
            "ownerId": oid,
            "repo": REPO,
            "branch": BRANCH,
            "autoDeployTrigger": "commit",
            "serviceDetails": {
                "buildCommand": "true",
                "publishPath": "./site",
            },
        })
        if st in (200, 201):
            static_svc = res.get("service", res)
            print(f"   ✅ создан: {static_svc.get('id')}")
            print(f"   URL: {static_svc.get('serviceDetails', {}).get('url') or static_svc.get('url')}")
        else:
            print(f"   ❌ ошибка HTTP {st}: {res}")
            static_svc = None

    # ── 5. API ────────────────────────────────────────────────────────
    if API_NAME in existing:
        print(f"\n⏭  API «{API_NAME}» уже существует — пропускаю")
        api_svc = existing[API_NAME]
    else:
        print(f"\n→ Создаю API-сервис «{API_NAME}» …")
        st, res = call("POST", "/services", {
            "type": "web_service",
            "name": API_NAME,
            "ownerId": oid,
            "repo": REPO,
            "branch": BRANCH,
            "autoDeployTrigger": "commit",
            "serviceDetails": {
                "runtime": "node",
                "plan": os.environ.get("API_PLAN", "starter"),
                "region": "frankfurt",
                "buildCommand": "true",
                "startCommand": "node autosale/server.js",
                "healthCheckPath": "/healthz",
                "numInstances": 1,
                "envSpecificDetails": {
                    "buildCommand": "true",
                    "startCommand": "node autosale/server.js",
                },
            },
            "envVars": [
                {"key": "PRICE", "value": "9.9"},
                {"key": "PUBLIC_URL", "value": f"https://{STATIC_NAME}.onrender.com"},
                {"key": "KEEP_AWAKE", "value": "0"},
                {"key": "ADMIN_KEY", "value": admin_key or "CHANGE_ME_" + os.urandom(4).hex()},
            ],
        })
        if st in (200, 201):
            api_svc = res.get("service", res)
            print(f"   ✅ создан: {api_svc.get('id')}")
        else:
            print(f"   ❌ ошибка HTTP {st}: {res}")
            api_svc = None

    # ── 6. итог ───────────────────────────────────────────────────────
    print("\n" + "=" * 62)
    print(" ГОТОВО. Что дальше:")
    print("=" * 62)
    print(f"""
1. Сайт:  https://{STATIC_NAME}.onrender.com   ← Google видит его всегда
2. API:   https://{API_NAME}.onrender.com      ← только для оплаты

3. В файлах site/*.html замени домен API, если он другой:
      grep -rl "api.antikamera-pro.onrender.com" site/ | xargs sed -i \\
        's|api.antikamera-pro.onrender.com|{API_NAME}.onrender.com|g'
   и запушь: git add -A && git commit -m "switch API host" && git push

4. Проверь:
      curl https://{API_NAME}.onrender.com/healthz
      curl -I https://{STATIC_NAME}.onrender.com/robots.txt

5. Когда всё заработает — можно удалить старый «antikamera-pro»
   (он ест твои 750 часов). Но НЕ удаляй, пока не проверишь новый API.
""")

    with open(os.path.expanduser("~/render_migrate_result.json"), "w") as f:
        json.dump({"static": static_svc, "api": api_svc}, f, indent=2, ensure_ascii=False)
    print("Детали сохранены: ~/render_migrate_result.json")


if __name__ == "__main__":
    main()
