#!/usr/bin/env bash
# Runs tdkit check against the demo server (start scripts/demo-server.sh first).
#   scripts/check.sh 1,2,3        levels 1-3, webhook mode
#   scripts/check.sh 4            level 4 alone
#   scripts/check.sh 1,2,3,4      everything in one check
# TDKIT_CMD overrides the tdkit command; TD_DOCS the contract checkout (tdkit docs prints it).
set -uo pipefail
cd "$(dirname "$0")/../demo"
LEVELS="${1:-1,2,3,4}"
TDKIT="${TDKIT_CMD:-uvx --from git+https://github.com/Tribunedesk/tribunedesk-cms-kit@v1.8.2 tdkit}"
DOCS="${TD_DOCS:?set TD_DOCS to the path tdkit docs printed}"
CLI="node node_modules/strapi-plugin-tribunedesk/bin/tribunedesk.js"
REPORT="${REPORT:-../.tribunedesk/tdkit-report.json}"
MODE=webhook
[ "$LEVELS" = "4" ] && MODE=none
ARGS=(--levels "$LEVELS" --mode "$MODE" --docs "$DOCS" --json "$REPORT")
if [ "$MODE" = webhook ]; then
  ARGS+=(--webhook http://127.0.0.1:1337/api/tribunedesk/webhook --inspect-cmd "$CLI inspect {article_id}"
         --publish-cmd "$CLI publish {article_id}" --taxonomy-sync-cmd "$CLI taxonomy-sync" --social-flag)
fi
if [[ "$LEVELS" == *4* ]]; then
  ARGS+=(--sync-cmd "$CLI sync" --media-inspect-cmd "$CLI media-inspect {cms_media_id}"
         --media-add-cmd "$CLI media-add {file}" --media-edit-cmd "$CLI media-edit {cms_media_id} {field} {value}"
         --media-delete-cmd "$CLI media-delete {cms_media_id}" --reset-cmd "$CLI reset"
         --media-fields alt,caption --backfill)
  [ "$MODE" = webhook ] && ARGS+=(--body-images)
fi
exec $TDKIT check "${ARGS[@]}"
