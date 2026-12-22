#!/usr/bin/env bash
cd "$(dirname "$0")"
export PYTHONPATH=.
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
