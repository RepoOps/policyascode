#!/bin/sh
# RepoOps hook launcher (LDG-1214). Installed into a repository by
# `repoops adopt` and `repoops arm` at .claude/hooks/repoops-run.sh. Every
# hook entry RepoOps writes into .claude/settings.json runs through it:
#
#   sh .claude/hooks/repoops-run.sh repoops-briefing.mjs
#   sh .claude/hooks/repoops-run.sh repoops-enforce/scripts/cc-pretooluse-enforce.mjs
#
# It runs the named script, a path under this folder, with the first node it
# finds:
#
#   1. node on the PATH
#   2. the runtime the RepoOps browser build ships, found through the install
#      root's `current` file: $REPOOPS_LEAN_ROOT when set, else the default
#      root for this OS (lib/lean-shell/layout.mjs, defaultInstallRoot)
#
# So the settings file holds no per-machine path and reads the same for every
# teammate. With no runtime found it prints one line on stderr and exits 0: a
# missing runtime never blocks a session.
#
# Claude Code runs a hook command in Git Bash on Windows and in sh on macOS
# and Linux, so this file is plain POSIX sh.

# >>> repoops node resolution (a test keeps this block equal in .githooks/prepare-commit-msg)
repoops_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*) repoops_d="${LOCALAPPDATA:-$HOME/AppData/Local}/Programs/RepoOps Browser"; repoops_n=node.exe ;;
    Darwin) repoops_d="$HOME/Library/Application Support/RepoOps Browser"; repoops_n=node ;;
    *) repoops_x="${XDG_DATA_HOME:-}"
      case "$repoops_x" in /*) ;; *) repoops_x="$HOME/.local/share" ;; esac
      repoops_d="$repoops_x/repoops-browser"; repoops_n=node ;;
  esac
  for repoops_r in "${REPOOPS_LEAN_ROOT:-}" "$repoops_d"; do
    [ -n "$repoops_r" ] && [ -f "$repoops_r/current" ] || continue
    repoops_v=$(tr -d '\r\n' <"$repoops_r/current")
    case "$repoops_v" in ""|*/*|.*) continue ;; esac
    if [ -x "$repoops_r/$repoops_v/runtime/$repoops_n" ]; then
      echo "$repoops_r/$repoops_v/runtime/$repoops_n"
      return 0
    fi
  done
  return 1
}
# <<< repoops node resolution

# The script path is relative to this folder. A subfolder is fine (the
# enforcement hook an armed detector installs lives in one, LDG-1215); an
# absolute path, a backslash or a `..` segment is refused.
script="${1:-}"
case "$script" in
  ""|/*|*\\*|..|../*|*/../*|*/..) echo "RepoOps hook launcher: no hook script named" >&2; exit 0 ;;
esac
shift
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0
if ! node=$(repoops_node); then
  echo "RepoOps: no Node.js runtime found (install Node.js or the RepoOps app), so $script did not run" >&2
  exit 0
fi
exec "$node" "$here/$script" "$@"
