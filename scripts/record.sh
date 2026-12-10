#!/bin/sh
# `npm run record`: runs the fixture recorder (tests/recorder.mjs) with the maintainer's env file.
#
# The env file (default ~/.config/lib-unifi/recorder.env, override with LIB_UNIFI_RECORDER_ENV=<file>) holds BASE_URL,
# UNIFI_USERNAME, PASSWORD, UNIFI_SPKI_PIN (the pinned key of the console) and, for the official reads, API_KEY. This script only checks that the file exists; it never
# reads or prints it (Node's --env-file loads it). Arguments after `npm run record --` replace the default `--site default`.
#
# The env file is the ONLY source of those settings: Node's --env-file does not override variables already in the environment, so
# the recorder's variables are removed from the environment first. An exported BASE_URL, API_KEY, PASSWORD or UNIFI_SPKI_PIN from
# another project can then never decide where the controller login goes or which key it trusts.

env_file="${LIB_UNIFI_RECORDER_ENV:-$HOME/.config/lib-unifi/recorder.env}"

# npm runs scripts from the package root and names the directory the command was typed in with INIT_CWD, so a relative path is
# made absolute against that (a direct `sh scripts/record.sh` falls back to the current directory).
case "$env_file" in
	/*) ;;
	*) env_file="${INIT_CWD:-$PWD}/$env_file" ;;
esac

if [ ! -f "$env_file" ]; then
	echo "record: env file not found: $env_file (create it, or point LIB_UNIFI_RECORDER_ENV at yours)" >&2
	exit 1
fi

cd "$(dirname "$0")/.." || exit 1

if [ "$#" -eq 0 ]; then
	set -- --site default
fi

exec env -u BASE_URL -u UNIFI_USERNAME -u PASSWORD -u API_KEY -u UNIFI_SPKI_PIN -u SITE -u OUT_DIR node "--env-file=$env_file" tests/recorder.mjs "$@"
