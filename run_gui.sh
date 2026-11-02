#!/usr/bin/env bash
npm --prefix src/web run build &&
uv run integrate-ui serve "$@"
