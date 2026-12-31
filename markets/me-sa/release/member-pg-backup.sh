#!/bin/bash
# Cold copies for an unused, verified-closed SA member cluster only.
# This drill neither handles live accounts nor attests to downstream erasure.
# Run exclusively in a disconnected maintenance container after --verify-closed
# and clean shutdown. The same exclusive operator must pin that report and
# shutdown together. Re-run --verify-closed after isolated startup of the copy.
set -Eeuo pipefail
set -C
shopt -s inherit_errexit
umask 077
export LC_ALL=C PATH=/usr/lib/postgresql/16/bin:/usr/bin:/bin
readonly bin=/usr/lib/postgresql/16/bin data=/var/lib/postgresql/data backup=/backup proof=/proof
phase=INPUT
exec 3>&2 2>/dev/null
finish() {
  local code=$?
  trap - EXIT
  if (( code != 0 )); then
    printf 'MEMBER_PG_BACKUP_REFUSED %s\n' "$phase" >&3
    exit 2
  fi
}
trap finish EXIT
trap 'exit 2' HUP INT TERM

# Require three separate mount points, with no descendant mounts or bind aliases.
check_mounts() {
  local path
  for path in "$data" "$backup" "$proof"; do
    [[ -d $path && ! -L $path && $(realpath -e -- "$path") == "$path" ]]
  done
  [[ $(stat -c %u:%g:%a "$data") == 25431:25431:700 ]]
  [[ $(stat -c %u:%g:%a "$backup") == 25431:25431:700 ]]
  [[ $(stat -c %u:%g:%a "$proof") == 0:0:755 ]]
  awk -v data="$data" -v backup="$backup" -v proof="$proof" -v d="$1" -v b="$2" '
    BEGIN { mode[data]=d; mode[backup]=b; mode[proof]="ro" }
    {
      for (p in mode) {
        if (index($5,p "/")==1) bad=1
        if ($5!=p) continue
        seen[p]++
        if (!index("," $6 ",","," mode[p] ",")) bad=1
        dev[p]=$3; root[p]=$4
      }
    }
    END {
      for (p in mode) {
        if (seen[p]!=1) bad=1
        for (q in mode) if (p!=q && dev[p]==dev[q] &&
          (root[p]=="/" || root[p]==root[q] || index(root[q],root[p] "/")==1)) bad=1
      }
      exit bad ? 1 : 0
    }' /proc/self/mountinfo
}

empty_target() {
  local found
  found=$(find "$1" -mindepth 1 -maxdepth 1 -printf x -quit)
  [[ -z $found ]]
}

trusted_file() {
  [[ -f $1 && ! -L $1 && $(realpath -e -- "$1") == "$1" ]]
  [[ $(stat -c %u:%g:%a "$1") == 0:0:444 && $(stat -c %h "$1") == 1 ]]
  [[ $(stat -c %s "$1") -le 2048 ]]
}

# The tree is private, with no symlinks, external tablespaces, hard links,
# special nodes, path escapes or text delimiters in names.
check_tree() {
  local found
  [[ -d $1 && ! -L $1 && $(realpath -e -- "$1") == "$1" ]]
  found=$(cd -- "$1" && find . -xdev -regextype posix-extended \
    \( ! -uid 25431 -o ! -gid 25431 -o \
      ! \( \( -type d -perm 0700 \) -o \( -type f -perm 0600 -links 1 \) \) -o \
      ! -regex '\.(/[A-Za-z0-9_][A-Za-z0-9._-]*)*' \) -printf x -quit)
  [[ -z $found ]]
}

digest() {
  local out
  out=$(sha256sum <"$1")
  printf '%s' "${out%% *}"
}

# Exact single-line report from the checked admin command. Never execute its contents.
closed_report() {
  local expected=${1:-} line pattern
  trusted_file "$proof/closed.json"
  line=$(<"$proof/closed.json")
  printf '%s\n' "$line" | cmp -s - "$proof/closed.json"
  pattern='^\{"status":"VERIFIED_CLOSED","realmDigest":"[a-f0-9]{64}","clusterDigest":"'
  pattern+='([a-f0-9]{64})'
  pattern+='","planDigest":"[a-f0-9]{64}","scripts":18,"roles":6,"tables":34,"functions":49,"triggers":13,'
  pattern+='"users":0,"sessions":0,"invites":0,"releases":0,"usage":0,"verifiedAt":[1-9][0-9]{12}\}$'
  [[ $line =~ $pattern ]]
  cluster_digest=${BASH_REMATCH[1]}
  [[ -z $expected || $expected == "$cluster_digest" ]]
}

verify_cluster() {
  local dir=$1 marker control system hashed checks
  check_tree "$dir"
  printf '16\n' | cmp -s - "$dir/PG_VERSION"
  for marker in postmaster.pid backup_label tablespace_map standby.signal recovery.signal; do
    [[ ! -e $dir/$marker ]]
  done
  [[ -f $dir/global/pg_control && -d $dir/pg_tblspc && -d $dir/pg_wal && -d $dir/base ]]
  empty_target "$dir/pg_tblspc"
  control=$("$bin/pg_controldata" "$dir" 2>&1)
  [[ $control != *WARNING* && $control != *warning* ]]
  grep -Eq '^Database cluster state:[[:blank:]]+shut down$' <<<"$control"
  grep -Eq '^Data page checksum version:[[:blank:]]+1$' <<<"$control"
  system=$(awk -F ':[[:blank:]]+' '$1=="Database system identifier" {print $2}' <<<"$control")
  [[ $system =~ ^[1-9][0-9]{15,19}$ ]]
  hashed=$(printf '%s' "$system" | sha256sum)
  closed_report "${hashed%% *}"
  checks=$("$bin/pg_checksums" --check -D "$dir" 2>&1)
  grep -Eq '^Bad checksums:[[:blank:]]+0$' <<<"$checks"
  grep -Eq '^Blocks scanned:[[:blank:]]+[1-9][0-9]*$' <<<"$checks"
}

# Enumerate from disk each time. Never pass a saved filename to a read or write
# operation. A mismatching manifest must not trigger reads outside the mounts.
file_inventory() (
  cd -- "$1"
  find . -xdev -type f -print0 | sort -z | xargs -0 -r sha256sum --
)
directory_inventory() (
  cd -- "$1"
  find . -xdev -type d -print | sort
)
compare_tree() {
  directory_inventory "$1" | cmp -s - "$backup/directories"
  file_inventory "$1" | cmp -s - "$backup/files.sha256"
}
copy_tree() {
  empty_target "$2"
  cp -R --no-dereference --no-clobber --reflink=never -- "$1/." "$2/"
}
metadata() {
  local report control folders files
  report=$(digest "$proof/closed.json")
  control=$(digest "$1/global/pg_control")
  folders=$(digest "$backup/directories")
  files=$(digest "$backup/files.sha256")
  printf '%s\n' 'QIYU_SA_MEMBER_CLOSED_COLD_V1' 'PG_VERSION=16' 'CHECKSUMS=1' 'STATE=shut down'
  printf 'CLUSTER=%s\n' "$cluster_digest"
  printf 'PREFLIGHT=%s\n' "$report"
  printf 'CONTROL=%s\n' "$control"
  printf 'DIRECTORIES=%s\n' "$folders"
  printf 'FILES=%s\n' "$files"
}

# A cluster identifier survives restarts. Only the independent, read-only
# operator proof can authorize this specific clean shutdown for a new copy.
# Existing sealed V1 restores use their original manifest and closed report.
verify_shutdown_pair() {
  local report control
  trusted_file "$proof/closed.pair"
  report=$(digest "$proof/closed.json")
  control=$(digest "$data/global/pg_control")
  printf 'QIYU_SA_MEMBER_CLOSED_PAIR_V1\nPREFLIGHT=%s\nCONTROL=%s\n' "$report" "$control" |
    cmp -s - "$proof/closed.pair"
}

archive_closed() {
  phase=ARCHIVE_MOUNTS
  check_mounts ro rw
  empty_target "$backup"
  phase=ARCHIVE_CONTROL
  verify_cluster "$data"
  phase=ARCHIVE_PAIR
  verify_shutdown_pair
  phase=ARCHIVE_COPY
  directory_inventory "$data" >"$backup/directories"
  file_inventory "$data" >"$backup/files.sha256"
  mkdir "$backup/data"
  copy_tree "$data" "$backup/data"
  phase=ARCHIVE_VERIFY
  verify_cluster "$backup/data"
  compare_tree "$backup/data"
  compare_tree "$data"
  verify_shutdown_pair
  metadata "$data" >"$backup/manifest"
  metadata "$backup/data" | cmp -s - "$backup/manifest"
  check_tree "$backup"
  sync -f "$backup"
  local seal
  seal=$(digest "$backup/manifest")
  [[ $seal =~ ^[0-9a-f]{64}$ ]]
  printf 'MEMBER_PG_ARCHIVED %s\n' "$seal"
}

restore_closed() {
  phase=RESTORE_MOUNTS
  check_mounts rw ro
  empty_target "$data"
  phase=RESTORE_SEAL
  trusted_file "$proof/manifest.sha256"
  check_tree "$backup"
  local names seal
  names=$(find "$backup" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
  [[ $names == $'data\ndirectories\nfiles.sha256\nmanifest' ]]
  [[ -d $backup/data && -f $backup/directories && -f $backup/files.sha256 && -f $backup/manifest ]]
  seal=$(digest "$backup/manifest")
  [[ $seal =~ ^[0-9a-f]{64}$ ]]
  printf '%s\n' "$seal" | cmp -s - "$proof/manifest.sha256"
  phase=RESTORE_VERIFY
  # Verify the entire pinned inventory before any PG utility parses the copy.
  closed_report
  metadata "$backup/data" | cmp -s - "$backup/manifest"
  compare_tree "$backup/data"
  verify_cluster "$backup/data"
  phase=RESTORE_COPY
  copy_tree "$backup/data" "$data"
  phase=RESTORE_CHECK
  verify_cluster "$data"
  compare_tree "$data"
  metadata "$data" | cmp -s - "$backup/manifest"
  printf '%s\n' "$(digest "$backup/manifest")" | cmp -s - "$proof/manifest.sha256"
  sync -f "$data"
  printf 'MEMBER_PG_RESTORED %s\n' "$seal"
}

[[ $# == 1 ]]
case "$1" in
  --archive-closed|--restore-closed) ;;
  *) exit 2 ;;
esac
phase=ISOLATION
[[ $(id -u) == 25431 && $(id -g) == 25431 && $(id -un) == postgres && -f /.dockerenv ]]
[[ $(ls -A /sys/class/net) == lo ]]
awk '/^(CapInh|CapPrm|CapEff|CapBnd|CapAmb):/ { if ($2!~/^0+$/) bad=1; n++ } END {exit bad||n!=5}' /proc/self/status
[[ $("$bin/pg_controldata" --version) == 'pg_controldata (PostgreSQL) 16.'* ]]
[[ $("$bin/pg_checksums" --version) == 'pg_checksums (PostgreSQL) 16.'* ]]
if [[ $1 == --archive-closed ]]; then
  archive_closed
else
  restore_closed
fi
