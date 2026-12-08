// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The page's stalls (lib/network-stall.ts), reported to the desktop shell
// that can repair them (apps/desktop/src-tauri/src/network_recovery.rs), with
// whether the page holds work a relaunch would lose. No bridge, or a shell
// too old to take the report: nothing is installed and nothing is reported.

import { type DesktopBridge, getDesktopBridge } from "~/lib/desktop-shell-contract"
import { installNetworkStallReporter } from "~/lib/network-stall"
import { pageHasUnsavedWork } from "~/lib/web-build"
import { inFlightUploadCount } from "~/modules/files/file-service"

/** Installs the reporter when the shell takes stall reports. True when it did. */
export function startNetworkStallReport(
  bridge: Pick<DesktopBridge, "networkStalled"> | null = getDesktopBridge(),
  hasUnsavedWork: () => boolean = () => pageHasUnsavedWork(inFlightUploadCount),
): boolean {
  if (bridge === null || typeof bridge.networkStalled !== "function") return false
  installNetworkStallReporter(() => {
    void bridge.networkStalled?.({ unsaved: hasUnsavedWork() }).catch(() => undefined)
  })
  return true
}
