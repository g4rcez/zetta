#!/bin/sh
# Starts adb and the emulator in the foreground. The virtual device is made on the first start and kept on the volume after that.
set -eu

if [ ! -c /dev/kvm ] || [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then
  echo "zetta-android: /dev/kvm is missing or not usable by this user (the server passes it with --device and --group-add)." >&2
  exit 78
fi

AVD=zetta
if ! avdmanager list avd 2>/dev/null | grep -q "Name: ${AVD}\$"; then
  echo "no" | avdmanager create avd --force --name "$AVD" \
    --package "system-images;android-${ANDROID_API};${SYSTEM_IMAGE};x86_64" --device pixel_6 >/dev/null
fi

adb start-server
# -no-window: nothing is drawn on a screen; the server reads the screen with `adb exec-out screencap`.
# swiftshader_indirect: software rendering, so no GPU is needed (or passed in). -no-snapshot-save: a stop is a power-off, not a snapshot.
exec emulator -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot-save -accel on \
  -gpu swiftshader_indirect -netdelay none -netspeed full -memory "${EMULATOR_RAM_MB:-3072}"
