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

wanted=$(apt-get -s -o Debug::NoLocking=1 install --no-install-recommends gcc | awk '/^Inst /{print $2}')
# The compiler proper is often installed already, where a moved gcc does not look for it.
proper=$(printf '%s\n' "$wanted" | sed -n 's/^gcc-\([0-9][0-9]*-.*linux-gnu\)$/cpp-\1/p')

mkdir -p "$bin" "$HOME/.local/share"
work=$(mktemp -d "$HOME/.local/share/user-cc.XXXXXX")
trap 'rm -rf "$work"' EXIT
(
  cd "$work"
  # shellcheck disable=SC2086 # one package name per word
  apt-get download $wanted $proper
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
