# Learned heavy-run memory suggestions

Adds optional `kind`, `os`, and `peakBasis` fields to `LoadEndedRun`, optional `suggestions` and `taskProjects` fields to the `inf:computer:load` request, and an optional `os` field to its response.
An older work computer ignores `suggestions` and `taskProjects` and sends no `kind`, `os`, or `peakBasis`; an older home ignores the new response and ended-run fields and sends no suggestions.
