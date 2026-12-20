#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export CHECKPOINT_DISABLE=1
terraform fmt -recursive -check deploy
for target in gcp aws azure; do
  echo "Testing deploy/$target"
  terraform -chdir="deploy/$target" init -input=false -backend=false -lockfile=readonly -no-color
  terraform -chdir="deploy/$target" validate -no-color
  terraform -chdir="deploy/$target" test -no-color
done
