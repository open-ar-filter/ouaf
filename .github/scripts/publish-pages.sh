#!/usr/bin/env bash
# Publishes a build on the branch GitHub Pages serves (#257), or removes one:
#
#   publish-pages.sh <remote> <branch> <target> <build-dir>   # put the build at <target>
#   publish-pages.sh <remote> <branch> <target> --remove      # remove <target>
#
# <target> is `.` for the site itself (the build of main) or `pr-preview/pr-<N>` for the preview of a pull request.
# Publishing the site keeps the previews (`pr-preview/`); publishing or removing a preview changes that folder only.
#
# The branch holds one commit, rewritten each time: every build carries the same wasm files, models and clips, and a
# history of them would grow the repository at each deployment. Two deployments may run at once (two pull requests):
# the push only succeeds if the branch is still the one that was read (`--force-with-lease`), else all is done again
# on the new one.
set -euo pipefail

remote=$1
branch=$2
target=$3
build=$4
if [[ "$target" != . && ! "$target" =~ ^pr-preview/pr-[0-9]+$ ]]; then
  echo "publish-pages: unexpected target: $target" >&2
  exit 2
fi
if [ "$build" != --remove ]; then
  build=$(cd "$build" && pwd)
  [ -f "$build/index.html" ] || { echo "publish-pages: no index.html in $build" >&2; exit 2; }
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for attempt in 1 2 3 4 5; do
  site="$work/site-$attempt"
  git init -q "$site"
  cd "$site"
  git remote add origin "$remote"
  expected=
  if git fetch -q --depth 1 origin "$branch" 2>/dev/null; then
    expected=$(git rev-parse FETCH_HEAD)
    git checkout -q --detach FETCH_HEAD
    git checkout -q --orphan publish
  else
    git checkout -q --orphan publish
  fi

  if [ "$target" = . ]; then
    # Everything but the previews.
    find . -mindepth 1 -maxdepth 1 ! -name .git ! -name pr-preview -exec rm -rf {} +
  else
    rm -rf "$target"
  fi
  if [ "$build" != --remove ]; then
    mkdir -p "$target"
    cp -R "$build/." "$target/"
  fi
  # Pages must not run Jekyll on the site: it drops the files whose name starts with an underscore.
  touch .nojekyll

  git add -A
  if [ -n "$expected" ] && git diff --cached --quiet "$expected"; then
    echo "publish-pages: nothing to change"
    exit 0
  fi
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -q --allow-empty -m "Deploy ${target/#./the site} (${GITHUB_SHA:-local})"
  if git push -q --force-with-lease="$branch:$expected" origin "HEAD:refs/heads/$branch"; then
    echo "publish-pages: $branch updated ($target)"
    exit 0
  fi
  echo "publish-pages: $branch moved meanwhile, attempt $attempt" >&2
  cd "$work"
  sleep $((attempt * 3))
done
echo "publish-pages: could not update $branch" >&2
exit 1
