#!/bin/bash
# Called by the standalone installer and used as the Debian postinst.
set -euo pipefail
[[ ${1:-configure} = configure ]] || exit 0
if ! id agenmobi >/dev/null 2>&1; then
  useradd -r -M -U -d /var/lib/agenmobi -s /usr/sbin/nologin agenmobi
fi
install -d -m 700 -o agenmobi -g agenmobi /var/lib/agenmobi /var/lib/agenmobi/state
install -d -m 750 -g agenmobi /etc/agenmobi
# Existing installations can keep a previously trusted LAN certificate.
if [[ -s /etc/agenmobi/server.key && -s /etc/agenmobi/server.crt && ! -e /etc/agenmobi/web.env ]]; then
  printf '%s\n' 'AGENMOBI_TLS_KEY=/etc/agenmobi/server.key' 'AGENMOBI_TLS_CERT=/etc/agenmobi/server.crt' >/etc/agenmobi/web.env
  chmod 600 /etc/agenmobi/web.env
fi
if [[ -d /run/udev ]]; then
  udevadm control --reload-rules
  udevadm trigger --action=change --subsystem-match=usb --property-match='ID_USB_INTERFACES=*:ff4201:*'
fi
if [[ -z ${2:-} ]]; then systemctl enable agenmobi.service; fi
if [[ -d /run/systemd/system ]]; then
  systemctl daemon-reload
  if [[ -z ${2:-} ]] || systemctl is-active --quiet agenmobi.service; then
    if [[ -n ${DPKG_MAINTSCRIPT_PACKAGE:-} ]]; then
      deb-systemd-invoke restart agenmobi-adb.service agenmobi.service
    else
      systemctl restart agenmobi-adb.service agenmobi.service
    fi
  fi
fi
echo 'Use sudo agenmobi-code --status to check access, then sudo agenmobi-code for a one-time login.'
