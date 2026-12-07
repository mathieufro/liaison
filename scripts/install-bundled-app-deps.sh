#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-ALv2
#
# Install a bundled app's own dependencies exactly as its committed bun.lock
# pins them.
#
# bundled-apps/* sit outside the bun workspace, so each one installs on its own.
# A plain `bun install` resolves every `^` range again, so two builds of the same
# commit could inline different dependency code under one app version, and an
# install root that already holds that version then refuses the new files
# (apps/api/src/modules/apps/version-dir.ts). So a build installs only from the
# app's committed lock: no lock, or a lock that no longer matches package.json,
# stops the build here with the fix to apply.
#
# Usage: bash scripts/install-bundled-app-deps.sh <app-dir>
# Used by scripts/build-bundled-app.sh and the CI jobs that install an app.

set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 <app-dir>" >&2
  exit 2
fi

APP_DIR="$1"
if [[ ! -f "${APP_DIR}/package.json" ]]; then
  echo "ERROR: ${APP_DIR} has no package.json" >&2
  exit 1
fi

if [[ ! -f "${APP_DIR}/bun.lock" ]]; then
  echo "ERROR: ${APP_DIR} has no bun.lock. A bundled app builds only from its committed lock," >&2
  echo "       so every build of a commit ships the same dependency code." >&2
  echo "       Fix: run \`bun install\` in ${APP_DIR}, commit its bun.lock and raise the" >&2
  echo "       app's version in app.manifest.json." >&2
  exit 1
fi

if ! (cd "${APP_DIR}" && bun install --frozen-lockfile); then
  echo "ERROR: ${APP_DIR}/bun.lock does not match the app's package.json (or a file: package" >&2
  echo "       it depends on), so the install would resolve other dependency code." >&2
  echo "       Fix: run \`bun install\` in ${APP_DIR}, commit the updated bun.lock and raise" >&2
  echo "       the app's version in app.manifest.json." >&2
  exit 1
fi
