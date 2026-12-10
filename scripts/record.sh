#!/bin/sh
# `npm run record`: runs the fixture recorder (tests/recorder.mjs) with the maintainer's env file.
#
# The env file (default ~/.config/lib-unifi/recorder.env, override with LIB_UNIFI_RECORDER_ENV=<file>) holds BASE_URL,
# UNIFI_USERNAME, PASSWORD and, for the official reads, API_KEY. This script only checks that the file exists; it never
# reads or prints it (Node's --env-file loads it). Arguments after `npm run record --` replace the default `--site default`.

env_file="${LIB_UNIFI_RECORDER_ENV:-$HOME/.config/lib-unifi/recorder.env}"

if [ ! -f "$env_file" ]; then
	echo "record: env file not found: $env_file (create it, or point LIB_UNIFI_RECORDER_ENV at yours)" >&2
	exit 1
fi

# The recorder runs from the repo root, so a relative path is made absolute against where the command was run first.
case "$env_file" in
	/*) ;;
	*) env_file="$PWD/$env_file" ;;
esac

cd "$(dirname "$0")/.." || exit 1

if [ "$#" -eq 0 ]; then
	set -- --site default
fi

exec node "--env-file=$env_file" tests/recorder.mjs "$@"
