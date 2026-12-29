#!/bin/bash
# A fresh one-use ticket crosses the existing pinned SSH connection, never the HTTP query string.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
host=${AGENMOBI_SSH_HOST:-}
if [[ -z "$host" && -f "$(dirname "$0")/ssh-host" ]]; then
  host=$(cat "$(dirname "$0")/ssh-host")
fi
: "${host:?Set AGENMOBI_SSH_HOST to a verified SSH alias}"
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || exit 1
sock="$HOME/.ssh/agenmobi-$host.sock"
opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -S "$sock")
tunnelHealthy() {
  ssh "${opts[@]}" -O check "$host" >/dev/null 2>&1 &&
    curl -q --noproxy '*' -fsS --max-time 5 http://127.0.0.1:17866/ -o /dev/null 2>/dev/null
}
if launchctl print "gui/$(id -u)/local.agenmobi.web-ssh" >/dev/null 2>&1; then
  configured=$(plutil -extract ProgramArguments.15 raw -o - "$HOME/Library/LaunchAgents/local.agenmobi.web-ssh.plist")
  if [[ "$configured" != "$host" ]]; then echo '本机端口已由其他 SSH 主机使用。' >&2; exit 1; fi
  if ! curl -q --noproxy '*' -fsS --max-time 12 http://127.0.0.1:17866/ -o /dev/null 2>/dev/null; then
    echo '无法连接主机，请检查 SSH 和 AgenMobi 服务。' >&2
    exit 1
  fi
elif ! tunnelHealthy; then
  # Rebuild just our own master after the Mac wakes or changes networks.
  ssh "${opts[@]}" -O exit "$host" >/dev/null 2>&1 || true
  ssh "${opts[@]}" -M -fNT -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -L 127.0.0.1:17866:127.0.0.1:17866 "$host" </dev/null >/dev/null 2>&1 || {
    echo '无法连接主机，请确认 SSH 连接和本机 17866 端口。' >&2
    exit 1
  }
  if ! tunnelHealthy; then
    echo '主机已连接，请检查 AgenMobi 服务是否正在运行。' >&2
    exit 1
  fi
fi
if [[ ${1:-} = --tunnel-only ]]; then exit 0; fi
ticket=$(ssh "${opts[@]}" "$host" agenmobi-code --ticket)
[[ $ticket =~ ^[0-9a-f]{48}$ ]] || exit 1
url="http://127.0.0.1:17866/#$ticket"
if [[ ${AGENMOBI_BACKGROUND:-} = 1 ]]; then
  open -g -a "Google Chrome" "$url"
else
  open -a "Google Chrome" "$url"
fi
