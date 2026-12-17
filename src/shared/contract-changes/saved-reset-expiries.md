# Banked reset expiry dates

An allowance row may carry `savedResets.expiresAtMs`, the reported expiry instants of available resets in epoch milliseconds, separate from `windows[].resetsAtMs`.
A newer panel quota read publishes the held count and any reported expiry dates, without the provider's IDs or applicable count.
An older sensor's row can still supply a held count, but its expiry is unreported; an older view ignores the additional expiry field.
