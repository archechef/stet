#!/bin/sh
# Run the preview-highlighting corpus end to end (packages/core/test/highlight.test.ts) with a real
# TeX: inside the preview's TeX image, with Node.js and git taken from the dev container's image
# (both Debian bookworm). Nothing is installed or downloaded: both images must be there already.
#
#   scripts/highlight-tex.sh                          # the corpus, compiled for real
#   STET_TEX_IMAGE=localhost/stet-preview-typst:1 scripts/highlight-tex.sh   # the Typst cases instead
#   STET_HIGHLIGHT_RECORD=1 scripts/highlight-tex.sh  # and record its page words anew
#
# Run it from the repository, after `npm run build` and `npm ci` in the dev container (it uses the
# container's node_modules volumes). Images: STET_DEV_IMAGE, STET_TEX_IMAGE.
set -eu
DEV_IMAGE=${STET_DEV_IMAGE:-localhost/stet-dev:latest}
TEX_IMAGE=${STET_TEX_IMAGE:-localhost/stet-preview-tex:1}
for image in "$DEV_IMAGE" "$TEX_IMAGE"; do
  podman image exists "$image" || { echo "The image $image isn't there; build it first." >&2; exit 1; }
done
repo=$(pwd)
# A worktree's .git names the repository's own git folder: mount that too.
common=$(git rev-parse --path-format=absolute --git-common-dir)
bin=$(mktemp -d)
trap 'rm -rf "$bin"' EXIT
cat >"$bin/git" <<'EOF'
#!/bin/sh
LD_LIBRARY_PATH=/dev-img/usr/lib/x86_64-linux-gnu:/dev-img/lib/x86_64-linux-gnu GIT_EXEC_PATH=/dev-img/usr/lib/git-core exec /dev-img/usr/bin/git "$@"
EOF
cat >"$bin/node" <<'EOF'
#!/bin/sh
exec /dev-img/usr/local/bin/node "$@"
EOF
chmod +x "$bin/git" "$bin/node"
exec podman run --rm --memory=4g --cpus=4 --userns=keep-id --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges --network=none \
  --mount "type=image,source=$DEV_IMAGE,destination=/dev-img" \
  -v "$bin":/xbin:ro -v "$repo":/workspaces/stet -v "$common":"$common":ro -w /workspaces/stet \
  -v stet-node-modules:/workspaces/stet/node_modules -v stet-node-modules-vscode:/workspaces/stet/packages/vscode/node_modules \
  -e HOME=/tmp -e PATH=/xbin:/usr/local/bin:/usr/bin:/bin -e STET_HIGHLIGHT_RECORD="${STET_HIGHLIGHT_RECORD:-}" -e STET_HIGHLIGHT_SHOW="${STET_HIGHLIGHT_SHOW:-}" \
  "$TEX_IMAGE" sh -c 'git config --global --add safe.directory "*" && node node_modules/vitest/vitest.mjs run packages/core/test/highlight.test.ts'
