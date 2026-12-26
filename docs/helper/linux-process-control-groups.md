# A Linux process table reads each process's control group

The Linux pass over `/proc` (`src/core/placed/linuxProcesses.ts`) reads each process's `cgroup` file beside its `stat`, `statm` and `cwd` link.
Each row carries the process's unified (version 2) control-group path from that file, which the heavy-run line follows (`docs/heavy-runs.md`, "A control group of the run's own").
`stat` is read again after `cgroup`,
and the path is kept only when the birth tick is the same,
so a program that took the number between the reads never lends its control group.
