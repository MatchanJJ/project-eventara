#!/usr/bin/env bash
# A self-signed certificate for localhost. Mailpit serves it for STARTTLS, and the Python
# API, which always upgrades SMTP to TLS and checks the certificate, trusts it through
# SSL_CERT_FILE (see python-api.sh).
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)/.tls"
mkdir -p "$DIR"
if [ ! -f "$DIR/cert.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=localhost" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -keyout "$DIR/key.pem" -out "$DIR/cert.pem" 2>/dev/null
  chmod 644 "$DIR/key.pem"
fi
echo "$DIR/cert.pem"
