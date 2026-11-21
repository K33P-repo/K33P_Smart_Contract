#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

npm install
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
fi

echo "Setup complete. Keep .env private. Address-only commands submit no transaction."
echo "Use a dedicated Preprod wallet and explicit test confirmation for integration tests."
