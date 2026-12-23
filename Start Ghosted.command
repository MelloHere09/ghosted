#!/bin/bash
# Double-click to open Ghosted in your browser. Close this window to stop it.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec python3 server.py
