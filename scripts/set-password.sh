#!/usr/bin/env bash
# Stores the Conscribo API password in ~/.config/conscribo-mcp/password (chmod 600).
# Uses `read -s` so the password never appears on screen or in shell history.
set -euo pipefail

dir="${HOME}/.config/conscribo-mcp"
file="${dir}/password"

mkdir -p "${dir}"
chmod 700 "${dir}"

read -r -s -p "Conscribo password: " pw1; echo
read -r -s -p "Repeat password: " pw2; echo

if [[ -z "${pw1}" ]]; then
  echo "Empty password, nothing written." >&2
  exit 1
fi
if [[ "${pw1}" != "${pw2}" ]]; then
  echo "Passwords do not match, nothing written." >&2
  exit 1
fi

umask 077
printf '%s' "${pw1}" > "${file}"
chmod 600 "${file}"
unset pw1 pw2
echo "Saved to ${file} (mode 600)."
