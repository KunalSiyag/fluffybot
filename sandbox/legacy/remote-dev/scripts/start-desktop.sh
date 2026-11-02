#!/bin/bash
# Desktop stack: Xvfb (virtual display) + XFCE + x11vnc (VNC on localhost:5901).
# Exposed to browsers via websockify/noVNC on :6080. Supervisord tracks x11vnc in foreground.
pkill -x Xvfb 2>/dev/null; pkill -x x11vnc 2>/dev/null; pkill -x xfce4-session 2>/dev/null
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
Xvfb :1 -screen 0 1440x900x24 &
sleep 2
DISPLAY=:1 startxfce4 &
if [ -f /root/.vnc/passwd ]; then AUTH_ARGS="-rfbauth /root/.vnc/passwd"; else AUTH_ARGS="-nopw"; fi
# shellcheck disable=SC2086
exec x11vnc -display :1 -forever -shared -rfbport 5901 -localhost $AUTH_ARGS -o /var/log/x11vnc.log
