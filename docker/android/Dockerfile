# An Android phone for Zetta computer use: a headless emulator in one container per phone (a computer_vm row with os "android").
# Build (the licences are Google's: you accept them by passing the argument, and the checksum is the one Google publishes for the zip):
#   docker build -t zetta-android:latest \
#     --build-arg ANDROID_ACCEPT_LICENSES=yes \
#     --build-arg CMDLINE_TOOLS_SHA256=<sha256 of the zip, from https://developer.android.com/studio#command-line-tools-only> \
#     docker/android
# Needs a Linux host with KVM (/dev/kvm). Started by apps/server/src/modules/computer/vm.ts (androidDockerArgs) with no capabilities,
# no-new-privileges, memory and processor limits, the one device /dev/kvm, and the emulator's state on a named volume. It publishes no
# port: the server drives it with `docker exec <container> adb ...`.
# x86_64 only: an emulator for another architecture does not get hardware acceleration on an x86_64 host.
FROM debian:trixie-slim

ARG ANDROID_ACCEPT_LICENSES=no
ARG CMDLINE_TOOLS_VERSION=11076708
ARG CMDLINE_TOOLS_SHA256
ARG ANDROID_API=34
ARG SYSTEM_IMAGE=google_apis
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8 TZ=Etc/UTC \
    ANDROID_SDK_ROOT=/opt/android-sdk ANDROID_HOME=/opt/android-sdk \
    PATH=/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/android-sdk/emulator:$PATH

RUN test "$ANDROID_ACCEPT_LICENSES" = yes || { echo "Pass --build-arg ANDROID_ACCEPT_LICENSES=yes to accept the Android SDK licences." >&2; exit 1; }; \
    test -n "$CMDLINE_TOOLS_SHA256" || { echo "Pass --build-arg CMDLINE_TOOLS_SHA256=<sha256 of the command-line tools zip>." >&2; exit 1; }; \
    apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip openjdk-21-jre-headless libpulse0 libnss3 libx11-6 libxcb1 libxkbcommon0 libgl1 procps \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --create-home --home-dir /home/agent --shell /bin/bash agent

RUN set -eu; \
    curl -fsSL -o /tmp/tools.zip "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip"; \
    echo "$CMDLINE_TOOLS_SHA256  /tmp/tools.zip" | sha256sum -c -; \
    mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools"; unzip -q /tmp/tools.zip -d /tmp/tools; \
    mv /tmp/tools/cmdline-tools "$ANDROID_SDK_ROOT/cmdline-tools/latest"; rm -rf /tmp/tools /tmp/tools.zip; \
    yes | sdkmanager --licenses >/dev/null; \
    sdkmanager --install "platform-tools" "emulator" "platforms;android-${ANDROID_API}" "system-images;android-${ANDROID_API};${SYSTEM_IMAGE};x86_64"; \
    chown -R agent:agent "$ANDROID_SDK_ROOT"

COPY entrypoint.sh /usr/local/bin/zetta-android-entrypoint
RUN chmod 0755 /usr/local/bin/zetta-android-entrypoint
ENV ANDROID_API=${ANDROID_API} SYSTEM_IMAGE=${SYSTEM_IMAGE}
USER agent
WORKDIR /home/agent
# /home/agent/.android holds the virtual device: a volume, so the phone keeps its apps and data across stops.
VOLUME ["/home/agent/.android"]
ENTRYPOINT ["/usr/local/bin/zetta-android-entrypoint"]
