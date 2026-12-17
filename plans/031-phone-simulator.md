# 031. Phone simulator

**Goal:** a bot gets an Android phone it can drive (screenshot, tap, swipe, type, install an APK, open a URL), and the person can watch it and take over. iOS comes later, on Macs only.

Naming: `apps/server/src/modules/phone` is telephony (phone numbers for bots). Name the new code `android` or `phone-sim`.

## What exists today

- A computer is a `computer_vm` row (`packages/db/src/schema/features.ts:932`): targets `vm|local|cua`, drivers `cua|agent-desktop`, os `debian|ubuntu`.
- One container per VM: `vmDockerArgs()` in `apps/server/src/modules/computer/vm.ts:176`, with no `--device` flag.
- `DesktopDriver` and `VmAction` in `computer/drivers/types.ts`. Existing drivers: `cua.ts`, `agent-desktop.ts`, `host-cua.ts`, `host-agent-desktop.ts`.
- Tools: `zetta:desktop` (`modules/chat/tools.ts`) and the run-tool MCP `computer_act` (`computer/run-tools.ts`).
- Desktop viewer over VNC: `apps/web/src/features/studio/vm-viewer.tsx`. Takeover with an epoch: `vm.ts:1024`.
- Only the mobile app's own e2e uses adb (`apps/mobile/e2e/android.ts`) and simctl (`apps/mobile/e2e/ios-driver.ts`). No KVM reference anywhere.

## Implementation (phased)

- **a. Image and driver.** `docker/android/Dockerfile`: a headless Android emulator (`-no-window`, software GPU), platform-tools, a pinned system image. Needs `/dev/kvm`, passed with `--device /dev/kvm` only for this VM kind. `computer/drivers/adb.ts` implements `DesktopDriver` through `docker exec <container> adb …` with argv arrays, never shell strings. `ready` checks `sys.boot_completed`, `screenshot` uses `exec-out screencap -p`.
- **b. Actions and read.** Extend `VmAction` with `tap`, `swipe`, `long_press`, `back`, `home`, `install{path}` and `open_url`. `type` uses `input text` with escaping. `read` runs `uiautomator dump` and returns indexed elements with bounds, so `click_element{n}` works. The APK path must pass `apps/server/src/modules/fs-inside.ts`.
- **c. Model.** Add os `android` and driver `adb` to the enums and check constraints (migration). `options()` in `vm.ts:969` reports android as unsupported, with a reason, when `/dev/kvm` or the image is missing. Separate limits because the emulator is heavy: `phoneMaxRunningPerUser` (default 1) and its own memory and CPU defaults, as typed settings.
- **d. Tools and rules.** Reuse `computer_act` and `zetta:desktop` with the new actions allowed only for android VMs. `computerCheck` in workspace rules maps them. The `create_vm` proposal accepts os `android`.
- **e. Live view and takeover.** A phone viewer component: frames from `GET /api/computer/vms/:id/screenshot` at 1 to 2 fps first, click mapped to device coordinates for tap, drag for swipe, a text field for typing. Takeover and hand-back reuse the epoch logic. A smoother stream (scrcpy) is a later step.
- **f. Docs.** Sections in `docs/operations/runtime-modes.md` and `docs/decisions/browser-computer.md`: Linux with KVM only, Docker Desktop on a Mac cannot run it, iOS would use `xcrun simctl` on a Mac host through the `local` target.

## Risks

- gVisor (`ZETTA_VM_RUNTIME=runsc`) cannot pass KVM through, so android VMs must ignore that setting.
- `--device /dev/kvm` loosens the isolation stance. Keep `--cap-drop=ALL` and `--security-opt=no-new-privileges`, and document it. `scripts/execution-isolation-probe.test.ts` only covers the harness sandbox.
- The desktop image is built by hand today (`packages/infra` does not build it). Do the same and consider an infra step later.

## Tests

- Driver command building and `uiautomator` XML parsing from fixtures.
- Epoch and human-in-control refusals.
- Capability reasons.
- A gated integration test (`ZETTA_TEST_ANDROID=1`, needs KVM) that boots, takes a screenshot and taps.

## Verify

On a Linux host with KVM: create a phone, have a bot install an APK and open a page, watch it, take over, hand back.
