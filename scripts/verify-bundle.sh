#!/usr/bin/env bash
# Checks a CC3 bundle before it is unpacked: the checksum, then the release signature.
# Usage: scripts/verify-bundle.sh <cc3-x.y.z.tar.gz> <release-public-key.asc>
# Uses a temporary keyring, so nothing is added to your own GnuPG keyring.
set -euo pipefail
BUNDLE="${1:?Give the bundle file}"
KEY="${2:?Give the release public key file}"
[ -f "$BUNDLE.sha256" ] || { echo "Missing $BUNDLE.sha256" >&2; exit 1; }
[ -f "$BUNDLE.asc" ] || { echo "Missing $BUNDLE.asc (the release signature)" >&2; exit 1; }

(cd "$(dirname "$BUNDLE")" && sha256sum -c "$(basename "$BUNDLE").sha256")

HOME_DIR="$(mktemp -d)"
trap 'rm -rf "$HOME_DIR"' EXIT
chmod 700 "$HOME_DIR"
gpg --homedir "$HOME_DIR" --batch --import "$KEY" 2>/dev/null
if gpg --homedir "$HOME_DIR" --batch --verify "$BUNDLE.asc" "$BUNDLE" 2>&1; then
  echo "Signature OK: $BUNDLE"
else
  echo "Signature check FAILED for $BUNDLE. Do not install it." >&2
  exit 1
fi
