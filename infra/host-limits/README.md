# Host limits

Fork infrastructure for a Linux computer that runs many agent programs under one account: kernel limits that Ubuntu's defaults set too low. It changes nothing in the app and nothing for other Infinitary users.

## File watchers

Each user may hold `fs.inotify.max_user_instances` inotify instances, 128 on Ubuntu. Every program that watches files holds at least one. Once they are all held, the next watch fails with `EMFILE`, so journeys that wait for a file change time out and the app can fail to launch. `60-infinitary-inotify.conf` raises the limit to 1024. The limit on watched files, `fs.inotify.max_user_watches`, stays as it is.

## Apply it

An administrator runs this once on each such computer, from a checkout of the repository. It applies at once and again at every boot:

```
sudo install -m 0644 infra/host-limits/60-infinitary-inotify.conf /etc/sysctl.d/ && sudo sysctl -p /etc/sysctl.d/60-infinitary-inotify.conf
```

`sysctl fs.inotify.max_user_instances` then reads 1024.

To undo it, run `sudo rm /etc/sysctl.d/60-infinitary-inotify.conf` and restart the computer.
