// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The entry of app-host.js, the native apps' host page script (native-host-page.ts).
import { bootNativeHostPage } from "./native-host-page"

/** The frame stylesheet, compiled in by build-app-frame.ts (`define`). */
declare const __LIAISON_FRAME_CSS__: string

bootNativeHostPage(window, { css: __LIAISON_FRAME_CSS__ })
