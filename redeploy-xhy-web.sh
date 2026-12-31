#!/usr/bin/env bash
# XHY Linux DSH Web：关闭旧服务 -> 备份并清理 -> 用新包从零部署。
# 用法：sudo bash redeploy-xhy-web.sh [安装包.tgz]
# 缺省安装包：/mnt/d/XHY-Plugin-fast/dist/shanghuiyi-admin-tools-1.19.2.tgz
# 可选环境变量：XHY_ID=超管编号（缺省读取旧 /etc/xhy-web/u1.env）
#   NODE_VERSION / PNPM_VERSION / DSH_VERSION / ORIGIN / LISTEN
set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  sed -n '2,6p' "$0"
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "请用 root 运行：sudo bash $0 [安装包.tgz]" >&2
  exit 1
fi

PKG="${1:-/mnt/d/XHY-Plugin-fast/dist/shanghuiyi-admin-tools-1.19.2.tgz}"
[[ -f "$PKG" ]] || { echo "找不到安装包：$PKG" >&2; exit 1; }
PKG="$(readlink -f "$PKG")"

NODE_VERSION="${NODE_VERSION:-24.24.0}"
PNPM_VERSION="${PNPM_VERSION:-10.34.10}"
DSH_VERSION="${DSH_VERSION:-0.4.0-rc.2}"
ORIGIN="${ORIGIN:-https://192.168.0.224:8443}"
LISTEN="${LISTEN:-0.0.0.0}"

WEB_ROOT=/opt/xhy-web
ETC_DIR=/etc/xhy-web
CERT_DIR=/etc/xhy-wsl
RUN_ROOT=/run/xhy-web
GATE_USER=xhy-web-gate
PERSON_USER=xhy-web-u1
BACKUP="/var/backups/xhy-web-$(date +%Y%m%d-%H%M%S).tar.gz"
STAGE="$(mktemp -d /tmp/xhy-redeploy-XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT

if [[ -z "${XHY_ID:-}" && -f "$ETC_DIR/u1.env" ]]; then
  XHY_ID="$(sed -n 's/^XHY_ID=//p' "$ETC_DIR/u1.env" | head -n 1)"
fi
if [[ ! "${XHY_ID:-}" =~ ^[1-9][0-9]{0,18}$ ]]; then
  echo "缺少有效的超管编号。请用：sudo XHY_ID=超管编号 bash $0 $PKG" >&2
  exit 1
fi

[[ "$(uname -m)" == "x86_64" ]] || { echo "仅支持 Linux x64" >&2; exit 1; }
for cmd in curl tar xz openssl systemctl systemd-creds systemd-tmpfiles runuser useradd groupadd pkill; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "缺少命令：$cmd" >&2; exit 1; }
done

echo "[1/8] 停止并移除旧服务"
mapfile -t units < <(systemctl list-units --all --plain --no-legend --type=service 'xhy-web@*.service' 2>/dev/null | awk '{print $1}' | grep -E '^xhy-web@[0-9]+\.service$' || true)
for unit in "${units[@]}"; do
  systemctl disable --now "$unit" >/dev/null 2>&1 || true
done
systemctl disable --now xhy-gateway.service >/dev/null 2>&1 || true
systemctl disable --now xhy-gateway-http.service >/dev/null 2>&1 || true
systemctl stop xhy-gateway.service >/dev/null 2>&1 || true
sleep 1
pkill -TERM -f "$WEB_ROOT/entry/node_modules/.bin/xhy-web" 2>/dev/null || true
pkill -TERM -f "$WEB_ROOT/dsh/node_modules/.bin/dsh web" 2>/dev/null || true
sleep 2
for u in $(getent passwd | awk -F: '$1 ~ /^xhy-web-u[0-9]+$/ || $1 == "xhy-web-gate" {print $1}'); do
  pkill -KILL -u "$u" 2>/dev/null || true
done
rm -f /etc/systemd/system/xhy-gateway.service /etc/systemd/system/xhy-gateway-http.service /etc/systemd/system/xhy-web@.service
rm -rf /etc/systemd/system/xhy-gateway.service.d /etc/systemd/system/xhy-web@.service.d
rm -f /etc/systemd/system/multi-user.target.wants/xhy-gateway.service
rm -f /etc/systemd/system/multi-user.target.wants/xhy-gateway-http.service
rm -f /etc/systemd/system/multi-user.target.wants/xhy-web@*.service
rm -f /etc/tmpfiles.d/xhy-web.conf
systemctl daemon-reload
systemctl reset-failed 'xhy-gateway.service' 'xhy-gateway-http.service' 'xhy-web@*.service' >/dev/null 2>&1 || true

echo "[2/8] 备份旧配置、个人数据和网关数据 -> $BACKUP"
mkdir -p /var/backups
BACKUP_PATHS=()
for p in "$ETC_DIR" /var/lib/xhy-web-u1 /var/lib/xhy-web-gate /var/lib/xhy-web-u[0-9]*; do
  if [[ -e "$p" ]]; then BACKUP_PATHS+=("$p"); fi
done
if ((${#BACKUP_PATHS[@]})); then
  tar -czf "$BACKUP" "${BACKUP_PATHS[@]}" 2>/dev/null || { echo "备份失败，停止部署。" >&2; exit 1; }
else
  BACKUP=""
fi
if [[ -f "$WEB_ROOT/localhost-ca.pem" && ! -f "$CERT_DIR/ca.pem" ]]; then
  install -d -m 700 "$CERT_DIR"
  cp "$WEB_ROOT/localhost-ca.pem" "$CERT_DIR/ca.pem"
  chmod 600 "$CERT_DIR/ca.pem"
fi

echo "[3/8] 清理旧用户、目录和加密密钥"
for u in $(getent passwd | awk -F: '$1 ~ /^xhy-web-u[0-9]+$/ || $1 == "xhy-web-gate" {print $1}'); do
  userdel -f "$u" >/dev/null 2>&1 || userdel "$u" >/dev/null 2>&1 || true
done
for g in $(getent group | awk -F: '$1 ~ /^xhy-web-u[0-9]+$/ || $1 == "xhy-web-gate" {print $1}'); do
  groupdel "$g" >/dev/null 2>&1 || true
done
rm -rf "$WEB_ROOT" "$ETC_DIR" "$RUN_ROOT" /var/lib/xhy-web-u1 /var/lib/xhy-web-gate
for p in /var/lib/xhy-web-u[0-9]*; do
  if [[ -e "$p" ]]; then rm -rf "$p"; fi
done

echo "[4/8] 安装 Node.js ${NODE_VERSION}、pnpm ${PNPM_VERSION}、DSH ${DSH_VERSION} 和新包"
mkdir -p "$WEB_ROOT"
NODE_TGZ="$STAGE/node.tar.xz"
curl -fsSL --retry 3 "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" -o "$NODE_TGZ"
tar -xJf "$NODE_TGZ" -C "$STAGE"
mv "$STAGE/node-v${NODE_VERSION}-linux-x64" "$WEB_ROOT/node"
export PATH="$WEB_ROOT/node/bin:$PATH"
NPM="$WEB_ROOT/node/bin/npm"
NODE="$WEB_ROOT/node/bin/node"
export npm_config_audit=false npm_config_fund=false PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

retry() {
  local n=1
  until "$@"; do
    if ((n >= 3)); then return 1; fi
    echo "  命令失败，第 $n 次重试..."
    n=$((n + 1))
    sleep 3
  done
}

install -d "$WEB_ROOT/pnpm" "$WEB_ROOT/dsh" "$WEB_ROOT/entry"
retry "$NPM" install --prefix "$WEB_ROOT/pnpm" --no-save --no-package-lock "pnpm@${PNPM_VERSION}"
retry "$NPM" install --prefix "$WEB_ROOT/dsh" --no-save --no-package-lock "@deepseek-ai/dsh@${DSH_VERSION}"
cp -f "$PKG" "$WEB_ROOT/plugin.tgz"
retry env PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 "$NPM" install --prefix "$WEB_ROOT/entry" --no-save --no-package-lock --omit=dev "$WEB_ROOT/plugin.tgz"
chmod 755 "$WEB_ROOT/entry/node_modules/shanghuiyi-admin-tools/linux-web/cli.mjs" \
  "$WEB_ROOT/entry/node_modules/shanghuiyi-admin-tools/mcp/cli.mjs"

echo "[5/8] 创建服务用户和运行时目录"
groupadd --system "$GATE_USER"
useradd --system --gid "$GATE_USER" --home-dir "/var/lib/$GATE_USER" --shell /usr/sbin/nologin --no-create-home "$GATE_USER"
groupadd --system "$PERSON_USER"
useradd --system --gid "$PERSON_USER" --home-dir "/var/lib/$PERSON_USER" --shell /usr/sbin/nologin --no-create-home "$PERSON_USER"
install -d -m 700 -o "$GATE_USER" -g "$GATE_USER" "/var/lib/$GATE_USER"
install -d -m 700 -o "$PERSON_USER" -g "$PERSON_USER" \
  "/var/lib/$PERSON_USER" "/var/lib/$PERSON_USER/work" \
  "/var/lib/$PERSON_USER/.local" "/var/lib/$PERSON_USER/.local/share"
cat > /etc/tmpfiles.d/xhy-web.conf <<EOF
d /run/xhy-web 0711 root root -
d /run/xhy-web/u1 2750 $PERSON_USER $GATE_USER -
EOF
systemd-tmpfiles --create /etc/tmpfiles.d/xhy-web.conf

echo "[6/8] 准备 TLS 证书、加密密钥、配置和 systemd 服务"
install -d -m 700 "$CERT_DIR"
if [[ ! -s "$CERT_DIR/fullchain.pem" || ! -s "$CERT_DIR/privkey.pem" ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 \
    -subj "/CN=XHY Local CA" -keyout "$STAGE/ca.key" -out "$CERT_DIR/ca.pem" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=localhost" \
    -keyout "$CERT_DIR/privkey.pem" -out "$STAGE/server.csr" >/dev/null 2>&1
  ORIGIN_HOST="${ORIGIN#https://}"
  ORIGIN_HOST="${ORIGIN_HOST%%/*}"
  ORIGIN_HOST="${ORIGIN_HOST%%:*}"
  SAN="DNS:localhost,IP:127.0.0.1"
  if [[ "$ORIGIN_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    SAN="$SAN,IP:$ORIGIN_HOST"
  else
    SAN="$SAN,DNS:$ORIGIN_HOST"
  fi
  printf 'subjectAltName=%s\n' "$SAN" > "$STAGE/server.ext"
  openssl x509 -req -sha256 -days 3650 -in "$STAGE/server.csr" \
    -CA "$CERT_DIR/ca.pem" -CAkey "$STAGE/ca.key" -CAcreateserial \
    -out "$CERT_DIR/fullchain.pem" -extfile "$STAGE/server.ext" >/dev/null 2>&1
  cp "$STAGE/ca.key" "$CERT_DIR/ca.key"
  chmod 600 "$CERT_DIR/ca.key"
fi
chmod 600 "$CERT_DIR/privkey.pem"
if [[ -f "$CERT_DIR/ca.pem" ]]; then
  cp "$CERT_DIR/ca.pem" "$WEB_ROOT/localhost-ca.pem"
  chmod 644 "$WEB_ROOT/localhost-ca.pem"
fi

install -d -m 750 -o root -g "$GATE_USER" "$ETC_DIR"
head -c 32 /dev/urandom | systemd-creds encrypt --name=xhy-admin.key - "$ETC_DIR/u1.cred" 2>/dev/null
chmod 600 "$ETC_DIR/u1.cred"
printf 'XHY_ID=%s\n' "$XHY_ID" > "$ETC_DIR/u1.env"
chmod 600 "$ETC_DIR/u1.env"
PERSON_UID="$(id -u "$PERSON_USER")"
cat > "$ETC_DIR/web.json" <<EOF
{
  "origin": "$ORIGIN",
  "listen": "$LISTEN",
  "cert": "/run/credentials/xhy-gateway.service/fullchain.pem",
  "key": "/run/credentials/xhy-gateway.service/privkey.pem",
  "people": [
    {"id":"$XHY_ID","uid":$PERSON_UID,"dir":"/run/xhy-web/u1"}
  ]
}
EOF
chgrp "$GATE_USER" "$ETC_DIR/web.json"
chmod 640 "$ETC_DIR/web.json"

cat > /etc/systemd/system/xhy-web@.service <<'EOF'
[Unit]
Description=XHY personal DSH instance %i
After=network.target systemd-tmpfiles-setup.service

[Service]
Type=exec
User=xhy-web-u%i
Group=xhy-web-u%i
WorkingDirectory=/var/lib/xhy-web-u%i/work
Environment=HOME=/var/lib/xhy-web-u%i DSH_HOME=/var/lib/xhy-web-u%i/.dsh XDG_DATA_HOME=/var/lib/xhy-web-u%i/.local/share
Environment=PATH=/opt/xhy-web/dsh/node_modules/.bin:/opt/xhy-web/pnpm/node_modules/.bin:/opt/xhy-web/node/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=/etc/xhy-web/u%i.env
LoadCredentialEncrypted=xhy-admin.key:/etc/xhy-web/u%i.cred
UMask=0077
ExecStart=/opt/xhy-web/entry/node_modules/.bin/xhy-web instance $XHY_ID /run/xhy-web/u%i
ExecStartPost=/bin/bash -c 'for t in {1..70}; do if test -S /run/xhy-web/u%i/auth.sock && test -S /run/xhy-web/u%i/web.sock; then exit 0; fi; sleep 1; done; exit 1'
TimeoutStartSec=80
Restart=on-failure
RestartSec=6

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/xhy-gateway.service <<'EOF'
[Unit]
Description=XHY HTTPS login gateway
Wants=xhy-web@1.service
After=network.target xhy-web@1.service

[Service]
Type=exec
User=xhy-web-gate
Group=xhy-web-gate
WorkingDirectory=/var/lib/xhy-web-gate
Environment=HOME=/var/lib/xhy-web-gate
Environment=PATH=/opt/xhy-web/node/bin:/usr/local/bin:/usr/bin:/bin
LoadCredential=fullchain.pem:/etc/xhy-wsl/fullchain.pem
LoadCredential=privkey.pem:/etc/xhy-wsl/privkey.pem
UMask=0077
ExecStartPre=/opt/xhy-web/entry/node_modules/.bin/xhy-web check /etc/xhy-web/web.json
ExecStart=/opt/xhy-web/entry/node_modules/.bin/xhy-web serve /etc/xhy-web/web.json
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=6

[Install]
WantedBy=multi-user.target
EOF
chmod 644 /etc/systemd/system/xhy-web@.service /etc/systemd/system/xhy-gateway.service

echo "[7/8] 在个人 DSH profile 中安装新插件"
retry runuser -u "$PERSON_USER" -- env -i \
  HOME="/var/lib/$PERSON_USER" \
  DSH_HOME="/var/lib/$PERSON_USER/.dsh" \
  XDG_DATA_HOME="/var/lib/$PERSON_USER/.local/share" \
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  PATH="$WEB_ROOT/dsh/node_modules/.bin:$WEB_ROOT/pnpm/node_modules/.bin:$WEB_ROOT/node/bin:/usr/local/bin:/usr/bin:/bin" \
  "$NODE" "$WEB_ROOT/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  plugin --profile web add "$WEB_ROOT/plugin.tgz"

echo "[8/8] 启动服务"
systemctl daemon-reload
systemctl enable xhy-web@1.service xhy-gateway.service >/dev/null
systemctl start xhy-web@1.service
systemctl start xhy-gateway.service
sleep 1
systemctl is-active --quiet xhy-web@1.service
systemctl is-active --quiet xhy-gateway.service
HTTP_CODE="$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "$ORIGIN/" || true)"
echo "登录入口 $ORIGIN/ 返回 HTTP $HTTP_CODE"
if [[ "$HTTP_CODE" != "200" ]]; then
  echo "入口未正常返回 200，请查看日志：" >&2
  journalctl -u xhy-web@1 -u xhy-gateway -n 30 --no-pager >&2
  exit 1
fi
echo "部署完成。"
[[ -n "$BACKUP" ]] && echo "旧数据备份：$BACKUP"
echo "查看日志：sudo journalctl -u xhy-gateway -u xhy-web@1 -f"
