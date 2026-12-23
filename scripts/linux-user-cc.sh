#!/bin/sh
# Gives a user without administrator rights a `cc` on a Debian or Ubuntu computer
# (docs/testing.md, "A Linux computer without a C compiler").
set -eu

bin="$HOME/.local/bin"
root="$HOME/.local/share/user-cc"

# The wrapper's own folder counts: a shell that has not picked it up yet must not install twice.
if found=$(PATH="$PATH:$bin" command -v cc); then
  echo "cc is already here: $found"
  exit 0
fi
# Headers outside /usr/include would need a sysroot of their own.
if [ ! -e /usr/include/stdio.h ]; then
  echo "The C library's headers (libc6-dev) are missing; only an administrator can install them." >&2
  exit 1
fi

# Captured first, because a pipeline would hide apt's failure. Naming libc6 holds it at the installed
# version: a newer libc on LD_LIBRARY_PATH would not match the computer's program loader.
plan=$(LC_ALL=C apt-get -s --no-upgrade --no-remove -o Debug::NoLocking=1 \
  install --no-install-recommends gcc libc6 libc6-dev)
# A moved gcc looks for its parts only beside itself, so it needs those this computer already has too.
wanted=$(printf '%s\n' "$plan" | awk '
  $1 != "Inst" { next }
  {
    version = ""
    for (i = 3; i <= NF && version == ""; i++) if ($i ~ /^\(/) version = substr($i, 2)
    want[$2] = version
  }
  $2 ~ /^gcc-[0-9]+(-.*linux-gnu)?$/ {
    split($2, part, "-")
    want["cpp-" part[2]] = version
    want["libgcc-" part[2] "-dev"] = version
    if (part[3] != "") want["cpp-" substr($2, 5)] = version
  }
  END { for (name in want) print name "=" want[name] }')
if [ -z "$wanted" ]; then
  echo "apt names no packages for gcc; only an administrator can repair this." >&2
  exit 1
fi

mkdir -p "$bin" "$HOME/.local/share"
work=$(mktemp -d "$HOME/.local/share/user-cc.XXXXXX")
# Until cc is in place, a stopped or failed run takes the unpacked tree with it.
trap 'rm -rf "$work"; [ -e "$bin/cc" ] || rm -rf "$root"' EXIT
# dash skips the EXIT trap on a signal unless the signal is turned into an exit.
trap 'exit 130' INT
trap 'exit 143' TERM
(
  cd "$work"
  # shellcheck disable=SC2086 # one package per word
  apt-get --no-allow-unauthenticated download $wanted
  for package in ./*.deb; do dpkg-deb -x "$package" root; done
)
rm -rf "$root"
mv "$work/root" "$root"

# Only the wrapper sees the unpacked libraries, so no other program loads them.
cat > "$work/cc" <<EOF
#!/bin/sh
LD_LIBRARY_PATH="$root/usr/lib/$(uname -m)-linux-gnu\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}" exec "$root/usr/bin/gcc" -B"$root/usr/bin/" "\$@"
EOF
chmod 755 "$work/cc"
printf 'int main(void) { return 0; }\n' > "$work/probe.c"
"$work/cc" -Wall -Werror -o "$work/probe" "$work/probe.c"
"$work/probe"
# Last, so a failed run leaves no cc behind.
mv "$work/cc" "$bin/cc"
echo "Installed cc in $bin"
