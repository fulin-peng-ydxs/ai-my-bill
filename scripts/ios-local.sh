#!/usr/bin/env bash
set -euo pipefail
# Inherit an existing round; only the outermost entry establishes its four-hour ceiling.
if [[ -z "${MYBILL_EXECUTION_DEADLINE:-}" ]]; then
  export MYBILL_EXECUTION_DEADLINE="$(( ($(date +%s) + 14400) * 1000 ))"
fi
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${PROJECT_ROOT}/scripts/toolchain.sh"
resolve_node
cd "${PROJECT_ROOT}"
exec node scripts/ios-local.mjs "$@"
