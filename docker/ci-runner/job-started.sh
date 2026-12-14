#!/bin/sh
set +e
nonce=$(/usr/bin/od -An -N16 -tx1 /dev/urandom | /usr/bin/tr -d ' \n')
verdict=$(/usr/bin/env -i \
  LANG=C.UTF-8 \
  GITHUB_EVENT_PATH="$GITHUB_EVENT_PATH" \
  GITHUB_EVENT_NAME="$GITHUB_EVENT_NAME" \
  GITHUB_REPOSITORY="$GITHUB_REPOSITORY" \
  GITHUB_REF="$GITHUB_REF" \
  GITHUB_ACTOR="$GITHUB_ACTOR" \
  /opt/genki-runner/node /opt/genki-runner/ci-runner-hook.ts /opt/genki-runner/maintainers.json --verdict "$nonce")
if [ -n "$nonce" ] && [ "$verdict" = "genki-runner-trusted $nonce" ]; then
  exit 0
fi
kill -KILL -1
exit 1
