# The first mate's source line names the build's own repository

The fork's captain asked for feedback, help and project links to go to the fork's own repository (INA-256, part own-links).
The standing rule that says where the first mate's source is public no longer types upstream's address: it reads `BRAND_REPOSITORY_PAGE` from `packaging/brand.json`, so a fork's first mate and the crewmates it briefs name the fork's repository, and upstream's own build still names upstream's.

What changed for the first mate: one standing rule's address. Nothing else in the rule moved, and the fixed context stays the same length in a build whose repository name has the same length.

Home: the standing rules list in `src/core/pi/piResources.ts`, the one place that line is said.

Served sentences removed or altered (`node scripts/served-sentences.ts`):

1. standing rules · self-source
   - Before: The same source is public at https://github.com/infinitary-labs/infinitary-apps; touch that project only when the captain asks.
   - After: The same source is public at the build's repository page; touch that project only when the captain asks.
   - Mark: kept, with the address read from the build's name setting instead of typed.
