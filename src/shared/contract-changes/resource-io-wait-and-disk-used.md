A sampled resource observation's processor facts may carry `ioWaitFraction`, the share of all processor time in the window that a Linux computer counted as waiting on I/O.
An unknown observation whose per-processor counters were refused may carry the same `ioWaitFraction`, and so may the unknown reading a receiver makes of it.
Each disk volume in a reading may carry `usedBytes`, the space its file system counts as used, beside the space still available.
The volume that reading's probe found the app's data folder on may carry `holdsAppData`, which a disk warning's kept location never moves.
An older computer omits them, and an older receiver ignores them.
