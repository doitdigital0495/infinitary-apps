# Heavy-run learned memory asks

MIKO-167's approved plan (part `fork-learned-asks`) lets heavy runs name a short `--kind <name>` label so the line learns memory asks from past whole-tree peaks per project, kind and operating system.

The one served home remains `CREWMATE_LOAD_LINE` in `src/core/pi/piResources.ts`. A crewmate is now told that `--kind <name>` is a short label (never command text), that `--memory-mib` may be omitted once a suggestion exists while `< 5` runs keep its own number, and that a finished run's stderr names the ask, its source and its measured peak memory. This adds about 45 tokens on a load-enabled crewmate; the first mate's fixed prompt is unchanged.

Altered served sentences (from `CREWMATE_LOAD_LINE` in `src/core/pi/piResources.ts`):

- Before: Use `infinitary-load-axi run --processors <number> --memory-mib <number> -- <program> [arguments]`; `infinitary-load-axi --help` says how a run waits and what stays reserved.
  After: Use `infinitary-load-axi run --processors <number> [--memory-mib <number>] [--kind <name>] -- <program> [arguments]`; `infinitary-load-axi --help` says how a run waits and what stays reserved.
- Added: Name `--kind <name>` (a short label, never command text) so the line learns from past whole-tree peaks and suggests memory on later runs; once a suggestion exists you may omit `--memory-mib`, and with fewer than five measured runs your `--memory-mib` stands.
- Before: Declare the whole run's processor and memory needs, including work outside its process tree; the app does not guess.
  After: Declare the whole run's processor and memory needs, and omit `--kind` with an explicit `--memory-mib` when significant memory runs outside the process tree.
- Before: A finished run's last stderr line names its measured peak memory beside your declaration; a later declaration of the same work may use it.
  After: A finished run's stderr names the ask, its source and its measured peak memory.
