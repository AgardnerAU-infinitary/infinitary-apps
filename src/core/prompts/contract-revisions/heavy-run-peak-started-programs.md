# A heavy run's peak counts the programs it started

The line now counts every program a run started in its peak, whatever process group the program is in, since tools such as pnpm 12 and GNU `timeout` start their work in a group of its own (#1763).
The end line and the load command's `run` help still said that the peak counts only the run's own process group (`heavy-run-peak-left-out.md`), so they now say that it counts the run's processes.
What they name as left out stays: a simulator, virtual machine or container that the system starts for the run, and resident memory that was compressed or swapped out.

Homes: the same three as in `heavy-run-peak-left-out.md`, none of them in a fixed prompt, so no fixed context grows.

## The end line

- Before: `(summed resident memory of the run's own process group, …); not in this figure: programs outside that group, such as a simulator the run booted or a virtual machine or container the system started for it, …`.
- After: `(summed resident memory of the run's processes, …); not in this figure: programs the run did not start itself, such as a simulator, virtual machine or container the system started for it, …`.
- A Mac's and a Windows computer's end lines change in the same two places.

## The `run` help

- Before: the summed memory of the run's own process group, which on a Mac includes graphics and compressed memory and on Windows is what the group committed. That figure leaves out programs outside the group, such as a simulator the run boots or a virtual machine or container the system starts for it.
- After: the summed memory of the run's processes, which on a Mac includes graphics and compressed memory and on Windows is what they committed. That figure leaves out programs the run did not start itself, such as a simulator, virtual machine or container the system starts for it.

## The launcher's usage text

- Before: Its last line names the peak memory the line measured in the run’s own process group, which leaves out such programs when the system starts them outside it.
- After: Its last line names the peak memory the line measured for the run’s processes, which leaves out such programs when the system starts them for it.
