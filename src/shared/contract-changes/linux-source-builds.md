This change defines Linux source build support and its runtime readiness marker.
A Linux amd64 worker appends `linux-source-bootstrap-ready` to its hello only while its bootstrap and supervised rollback are ready.
A home sends a Linux source build only when the worker lists both this change and the readiness marker; an older or unprepared worker remains ineligible.
The existing `source-builds` change continues to describe the Mac source-build order.
