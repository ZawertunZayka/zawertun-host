#!/bin/sh
set -eu
# Only project bridge names start with zh. Never match Wi-Fi, Ethernet or SSH clients.
iptables -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j REJECT 2>/dev/null || iptables -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j REJECT
