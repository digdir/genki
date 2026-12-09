#!/bin/sh
/opt/genki-runner/node /opt/genki-runner/ci-runner-hook.ts /opt/genki-runner/maintainers.json && exit 0
kill -KILL -1
exit 1
