#!/bin/sh
# `npm run capture:ui`: runs the capture tool (tests/capture-ui/run.mjs) with the maintainer's env file.
#
# The env file (default ~/.config/lib-unifi/recorder.env, override with LIB_UNIFI_RECORDER_ENV=<file>) holds BASE_URL,
# UNIFI_USERNAME, PASSWORD and UNIFI_SPKI_PIN — the same file the recorder uses. This script checks that the file exists and starts
# Node with `env -i` and a short list: HOME, PATH, TERM, LANG, TMPDIR, XDG_RUNTIME_DIR and the switch. So no DEBUG, proxy,
# NODE_OPTIONS, SELENIUM_REMOTE_URL or PLAYWRIGHT_* gets in. Core dumps are off here, and `0` is written into
# /proc/self/coredump_filter, which children inherit. The env file itself is read by the tool with `util.parseEnv`, not with Node's
# --env-file, so the login is never in the environment and no NODE_OPTIONS from that file counts.
#
# Arguments after `npm run capture:ui --` go to the tool: pass 1 knows --discover.

env_file="${LIB_UNIFI_RECORDER_ENV:-$HOME/.config/lib-unifi/recorder.env}"

case "$env_file" in
	/*) ;;
	*) env_file="${INIT_CWD:-$PWD}/$env_file" ;;
esac

if [ ! -f "$env_file" ]; then
	echo "capture: env file not found: $env_file (create it, or point LIB_UNIFI_RECORDER_ENV at yours)" >&2
	exit 1
fi

cd "$(dirname "$0")/.." || exit 1

ulimit -c 0 2>/dev/null || true
echo 0 > /proc/self/coredump_filter 2>/dev/null || true

# shellcheck disable=SC2086
# TMPDIR and XDG_RUNTIME_DIR are exported only when they hold a value: an empty variable would count as set for `env -i`,
# and the tool treats an empty one as unset anyway (lib-unifi#70 r1 M2).
exec env -i \
	HOME="$HOME" \
	PATH="$PATH" \
	TERM="${TERM:-}" \
	LANG="${LANG:-}" \
	${TMPDIR:+TMPDIR="$TMPDIR"} \
	${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"} \
	LIB_UNIFI_RECORDER_ENV="$env_file" \
	node tests/capture-ui/run.mjs "$@"
