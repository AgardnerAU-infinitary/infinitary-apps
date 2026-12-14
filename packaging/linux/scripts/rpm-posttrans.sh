#!/bin/sh
# The Fedora package's %posttrans (electron-builder.linux.yml), run once its
# whole transaction is done, after every removal script in it. rpm runs
# this package's install script before it takes away Firstmate 3000's
# package, which this one replaces, and taking that package away deletes
# Firstmate 3000's program and command. So the
# links at that old program path are made here again, once it is gone: the
# same step as packaging/linux/scripts/after-install.tpl's (docs/linux-packages.md,
# "The old program path").
for OLD in /opt/firstmate-3000/firstmate-3000 /usr/bin/firstmate-3000; do
  case "$(readlink -f "$OLD" 2>/dev/null)" in
    /opt/infinitary/*) ;;
    *) if [ -e "$OLD" ]; then continue; fi ;;
  esac
  mkdir -p "$(dirname "$OLD")"
  ln -sfn /opt/infinitary/infinitary "$OLD"
done

# The command, registered again (docs/linux-packages.md, "The command"). rpm
# runs the replaced copy's removal script after this copy's install script,
# and a copy whose removal script takes the command away on an upgrade too,
# as every copy before that script's fix does, leaves the upgrade with no
# /usr/bin/infinitary. The same step as after-install.tpl's, which leaves a
# registration already in place as it is.
if type update-alternatives >/dev/null 2>&1; then
  if [ -L /usr/bin/infinitary ] && [ -e /usr/bin/infinitary ] && [ "$(readlink /usr/bin/infinitary)" != /etc/alternatives/infinitary ]; then
    rm -f /usr/bin/infinitary
  fi
  update-alternatives --remove infinitary /opt/infinitary/infinitary >/dev/null 2>&1 || true
  update-alternatives --install /usr/bin/infinitary infinitary /opt/infinitary/resources/launcher/infinitary 100 || ln -sf /opt/infinitary/resources/launcher/infinitary /usr/bin/infinitary
else
  ln -sf /opt/infinitary/resources/launcher/infinitary /usr/bin/infinitary
fi
exit 0
