#!/bin/sh
set -eu

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 CERTIFICATE KEY NSS_DATABASE_DIRECTORY" >&2
  exit 2
fi

cert=$1
key=$2
database=$3

for file in "$database/cert9.db" "$database/key4.db"; do
  if [ ! -f "$file" ]; then
    echo "Existing NSS database required: $file" >&2
    exit 1
  fi
done

fingerprint=$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d :)
nickname="TouchKio-$fingerprint"
temporary=$(mktemp -d)
trap 'rm -f -- "$temporary/client.p12"; rmdir -- "$temporary"' EXIT

openssl pkcs12 -export -in "$cert" -inkey "$key" -name "$nickname" \
  -out "$temporary/client.p12" -passout pass:
pk12util -d "sql:$database" -i "$temporary/client.p12" -W "" -K ""
