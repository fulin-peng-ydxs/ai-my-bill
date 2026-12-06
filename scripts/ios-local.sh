#!/usr/bin/env bash
set -euo pipefail
# Task duration is controlled by the agent; this entry does not reset or enforce a task clock.
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${PROJECT_ROOT}/scripts/toolchain.sh"
resolve_node
cd "${PROJECT_ROOT}"
exec node scripts/ios-local.mjs "$@"
