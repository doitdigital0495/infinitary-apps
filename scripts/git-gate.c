/*
 * Holds a git back until the app can end it (src/core/workspace/gitRun.ts):
 * waits for one byte, then becomes the program it was given, keeping its
 * process id and group. With the sender gone the input ends and nothing runs,
 * so no program runs that the sender of that byte could not already end.
 * A compiled program, so the environment reaches git as it came: a shell
 * rewrites some of it, and an interpreter need not be installed.
 * Where the program cannot be become, its errno goes to descriptor 3, which
 * the program itself never holds: an exit code alone would read as git's own.
 */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

int main(int argc, char **argv) {
  char byte;
  if (argc < 2 || read(STDIN_FILENO, &byte, 1) != 1) return 1;
  fcntl(3, F_SETFD, FD_CLOEXEC);
  execvp(argv[1], argv + 1);
  dprintf(3, "%d", errno);
  return 127;
}
