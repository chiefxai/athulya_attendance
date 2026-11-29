#!/bin/sh
set -eu
api_gateway_url="${API_GATEWAY_URL:-}"
if [ -n "$api_gateway_url" ]; then
  case "$api_gateway_url" in
    https://[A-Za-z0-9.-]*) ;;
    *) echo "API_GATEWAY_URL must be an HTTPS URL with a hostname only" >&2; exit 1 ;;
  esac
  gateway_host="${api_gateway_url#https://}"
  case "$gateway_host" in
    ""|*[!A-Za-z0-9.-]*) echo "API_GATEWAY_URL must contain only a hostname" >&2; exit 1 ;;
  esac
  export API_GATEWAY_HOST="$gateway_host"
  envsubst '${API_GATEWAY_URL} ${API_GATEWAY_HOST}' < /etc/nginx/nginx.conf.template > /etc/nginx/conf.d/default.conf
else
  cp /etc/nginx/local.conf.template /etc/nginx/conf.d/default.conf
fi
