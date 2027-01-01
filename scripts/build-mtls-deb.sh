#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 ORIGINAL_ARM64_DEB OUTPUT_DEB" >&2
  exit 2
fi

original=$1
output=$2
if [ -e "$output" ]; then
  echo "Output already exists: $output" >&2
  exit 1
fi

expected=24ef7856a6e9d7ac66201015b2d2895bc642d1ea9d86d957f9142df28958891f
actual=$(sha256sum "$original" | cut -d' ' -f1)
if [ "$actual" != "$expected" ]; then
  echo "Original package does not match the official TouchKio 1.6.0 arm64 release" >&2
  exit 1
fi

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/touchkio-package-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

dpkg-deb -R "$original" "$work/package"
app="$work/package/usr/lib/touchkio/resources/app"
if [ "$(dpkg-deb -f "$original" Package)" != "touchkio" ] ||
   [ "$(dpkg-deb -f "$original" Version)" != "1.6.0" ] ||
   [ "$(dpkg-deb -f "$original" Architecture)" != "arm64" ]; then
  echo "Unexpected package metadata" >&2
  exit 1
fi

install -m 0644 "$root/js/webview.js" "$app/js/webview.js"
install -m 0644 "$root/js/client-certificate.js" "$app/js/client-certificate.js"
install -d -m 0755 "$work/package/usr/lib/touchkio-mtls"
install -m 0755 "$root/scripts/import-client-certificate.sh" "$work/package/usr/lib/touchkio-mtls/"
install -m 0755 "$root/scripts/certbot-client-deploy.sh" "$work/package/usr/lib/touchkio-mtls/"
sed -i 's/^Version: 1\.6\.0$/Version: 1.6.0+mtls.3/' "$work/package/DEBIAN/control"

(
  cd "$work/package"
  find usr -type f -print0 | LC_ALL=C sort -z | xargs -0 -r md5sum > DEBIAN/md5sums
)
dpkg-deb --root-owner-group --build "$work/package" "$output"
