#!/bin/sh
set -eu

if [ "$#" -lt 4 ] || [ "$#" -gt 5 ]; then
  echo "Usage: $0 USER LINEAGE TARGET_DIRECTORY NSS_DATABASE_DIRECTORY [--no-restart]" >&2
  exit 2
fi

user=$1
lineage=$2
target=$3
database=$4
restart=${5:-}
if [ -n "$restart" ] && [ "$restart" != "--no-restart" ]; then
  echo "Unknown option: $restart" >&2
  exit 2
fi
if [ "${RENEWED_LINEAGE:-}" != "$lineage" ]; then
  exit 0
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "The Certbot deploy hook must run as root" >&2
  exit 1
fi

group=$(id -gn "$user")
uid=$(id -u "$user")
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install -d -o root -g "$group" -m 0750 "$target"
umask 077
cert=$(mktemp "$target/.fullchain.XXXXXXXX")
key=$(mktemp "$target/.privkey.XXXXXXXX")
previous_key=
trap 'rm -f -- "$cert" "$key" ${previous_key:+"$previous_key"}' EXIT
trap 'exit 1' HUP INT TERM

install -o root -g "$group" -m 0640 "$lineage/fullchain.pem" "$cert"
install -o root -g "$group" -m 0640 "$lineage/privkey.pem" "$key"
runuser -u "$user" -- /bin/sh "$script_dir/import-client-certificate.sh" "$cert" "$key" "$database"

if [ -L "$target/privkey.pem" ] || { [ -e "$target/privkey.pem" ] && [ ! -f "$target/privkey.pem" ]; }; then
  echo "Existing private key is not a regular file: $target/privkey.pem" >&2
  exit 1
fi
if [ -e "$target/privkey.pem" ]; then
  previous_key=$(mktemp "$target/.previous-key.XXXXXXXX")
  cp -p -- "$target/privkey.pem" "$previous_key"
fi
mv -fT -- "$key" "$target/privkey.pem"
if ! mv -fT -- "$cert" "$target/fullchain.pem"; then
  if [ -n "$previous_key" ]; then
    if ! mv -fT -- "$previous_key" "$target/privkey.pem"; then
      echo "Could not restore the previous private key; it remains at $previous_key" >&2
      previous_key=
    fi
  elif ! rm -f -- "$target/privkey.pem"; then
    echo "Could not remove the newly deployed private key after the certificate replacement failed." >&2
  fi
  echo "Client certificate replacement failed; TouchKio was not restarted." >&2
  exit 1
fi

if [ "$restart" = "--no-restart" ]; then
  echo "Client certificate deployed; restart TouchKio to load it."
  exit 0
fi

runtime="/run/user/$uid"
if [ ! -S "$runtime/bus" ] && [ ! -S "$runtime/systemd/private" ]; then
  echo "Client certificate deployed, but the user manager is unavailable; restart TouchKio manually." >&2
  exit 0
fi
state=$(runuser -u "$user" -- env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$runtime" \
  systemctl --user show touchkio.service --property=ActiveState --value)
if [ "$state" = "active" ]; then
  runuser -u "$user" -- env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$runtime" \
    systemctl --user restart touchkio.service
  echo "Client certificate deployed and TouchKio restarted."
else
  echo "Client certificate deployed; TouchKio service is $state."
fi
