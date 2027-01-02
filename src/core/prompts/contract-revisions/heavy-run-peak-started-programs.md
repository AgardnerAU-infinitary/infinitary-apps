# A heavy run's peak counts the programs it started

The line's readings now count in a run's peak the programs they list and can tie to the run, outside its own process group too, since tools such as pnpm 12 and GNU `timeout` start their work in a group of its own (#1763).
The end line and the load command's `run` help still said that the peak counts only the run's own process group (`heavy-run-peak-left-out.md`), so they now say that it counts the run's processes.
On Windows the peak is the highest figure available from those readings and from Windows' own count, either of which can be missing; that count covers the run's job alone and is the only one to include a refused request, so the Windows words name both.
What they name as left out stays: a simulator, virtual machine or container that the system starts for the run, and resident memory that was compressed or swapped out.

Homes: the same three as in `heavy-run-peak-left-out.md`, none of them in a fixed prompt, so no fixed context grows.

## The end line

- Before: `(summed resident memory of the run's own process group, …); not in this figure: programs outside that group, such as a simulator the run booted or a virtual machine or container the system started for it, …`.
- After: `(summed resident memory of the run's processes, …); not in this figure: programs the run did not start itself, such as a simulator, virtual machine or container the system started for it, …`.
- A Mac's end line changes in the same two places.
- On Windows, before: `(the most the run's own process group had committed together, touched or not and any refused request included, which Windows counts against the memory ceiling; …)`.
- On Windows, after: `(memory touched or not, which Windows counts against the memory ceiling: the highest figure available from the line's readings, one every 2 seconds, of what the run's processes had committed together and from Windows' own count for the run's job alone, which includes any request refused there; …)`.

## The `run` help

- Before: the summed memory of the run's own process group, which on a Mac includes graphics and compressed memory and on Windows is what the group committed. That figure leaves out programs outside the group, such as a simulator the run boots or a virtual machine or container the system starts for it.
- After: the summed memory of the run's processes, which on a Mac includes graphics and compressed memory. On Windows it is committed memory: the highest figure available from the line's readings of what the run's processes had committed together and from Windows' own count for the run's job alone. That figure leaves out programs the run did not start itself, such as a simulator, virtual machine or container the system starts for it.

## The launcher's usage text

- Before: Its last line names the peak memory the line measured in the run’s own process group, which leaves out such programs when the system starts them outside it.
- After: Its last line names the peak memory the line measured for the run’s processes, which leaves out such programs when the system starts them for it.
