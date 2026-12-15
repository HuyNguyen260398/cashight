#!/usr/bin/env bash
# Tests check-plan.sh against the fixtures next to it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
failures=0
expect() { # <want-exit> <want-output-substring|-> <mode> <fixture>
  local want=$1 text=$2 out code=0
  out=$(bash "$here/check-plan.sh" "$3" "$here/fixtures/$4" 2>&1) || code=$?
  if [ "$code" != "$want" ]; then
    echo "FAIL: $3 $4 exited $code, want $want: $out"; failures=$((failures + 1))
  elif [ "$text" != "-" ] && [[ $out != *"$text"* ]]; then
    echo "FAIL: $3 $4 output lacks '$text': $out"; failures=$((failures + 1))
  fi
}
expect 0 - move move-ok.json
expect 1 'FAIL: aws_dynamodb_table.cashight ["update"]' move move-update.json
expect 0 - move move-sensitive-only.json
expect 0 - retire retire-ok.json
expect 1 'FAIL: aws_dynamodb_table.cashight ["delete"]' retire retire-table.json
expect 2 - other move-ok.json
[ "$failures" -eq 0 ] && echo "check-plan: all tests passed" || exit 1
