// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, test } from "bun:test"
import { auditAndroid, auditIos, isSymbolName, parseIosDebugDescription } from "./native-a11y-audit"

// Shaped like XCUIApplication.debugDescription, as WalkShotsUITests saves it.
const IOS = `Attributes: Application, 0x10b956450, pid: 66084, label: 'Liaison'
Element subtree:
 →Application, 0x10b956450, pid: 66084, label: 'Liaison'
    Window (Main), 0x107d54a40, {{0.0, 0.0}, {402.0, 874.0}}
      Other, 0x1, {{0.0, 0.0}, {402.0, 874.0}}, identifier: 'home-list'
        Button, 0x2, {{16.0, 62.0}, {44.0, 44.0}}, identifier: 'BackButton', label: 'Back'
        Button, 0x3, {{340.0, 62.0}, {44.0, 44.0}}, identifier: 'thread-more'
        Button, 0x4, {{290.0, 62.0}, {44.0, 44.0}}, identifier: 'thread-share', label: 'square.and.arrow.up'
        Button, 0x5, {{0.0, 0.0}, {0.0, 0.0}}, identifier: 'hidden-button'
        Button, 0x10, {{348.7, 66.0}, {30.7, 36.0}}, identifier: 'chats-compose', label: 'New conversation'
          Button, 0x11, {{348.7, 66.0}, {30.7, 36.0}}
            Image, 0x12, {{354.3, 72.7}, {23.0, 23.0}}, identifier: 'square.and.pencil', label: 'Compose'
        TextField, 0x6, {{16.0, 700.0}, {300.0, 44.0}}, identifier: 'composer', placeholderValue: 'Message'
        SearchField, 0x7, {{16.0, 120.0}, {300.0, 36.0}}, identifier: 'search', value: 'abc'
        Cell, 0x8, {{0.0, 200.0}, {402.0, 60.0}}, identifier: 'row-1'
          StaticText, 0x9, {{16.0, 210.0}, {200.0, 20.0}}, label: 'Order from Kestrel, it\\'s late'
        Cell, 0xa, {{0.0, 260.0}, {402.0, 60.0}}, identifier: 'row-2'
          Image, 0xb, {{16.0, 270.0}, {20.0, 20.0}}
        Switch, 0xc, {{16.0, 320.0}, {370.0, 52.0}}, identifier: 'toggle', label: 'Mute', value: 1
          StaticText, 0x13, {{32.0, 336.0}, {40.0, 20.0}}, label: 'Mute'
          Switch, 0x14, {{309.0, 332.0}, {63.0, 28.0}}, value: 1
        SegmentedControl, 0x15, {{32.0, 400.0}, {338.0, 31.0}}, identifier: 'sections'
          Button, 0x16, {{32.0, 400.0}, {112.0, 31.0}}, label: 'Overview'
        TextView, 0x17, {{16.0, 440.0}, {370.0, 28.0}}, identifier: 'editor.block.1', value: Cash forecast
        Cell, 0x18, {{16.0, 480.0}, {370.0, 52.0}}
          TextField, 0x19, {{32.0, 495.0}, {338.0, 22.0}}, identifier: 'org.name', placeholderValue: 'Organization name', value: Resonant
    WebView, 0x20, {{0.0, 600.0}, {402.0, 200.0}}
      Button, 0x21, {{0.0, 600.0}, {40.0, 40.0}}
    Keyboard, 0xd, {{0.0, 600.0}, {402.0, 274.0}}
      Key, 0xe, {{0.0, 600.0}, {40.0, 40.0}}
      Button, 0xf, {{0.0, 650.0}, {40.0, 40.0}}
Path to element:
 →Application, 0x10b956450, pid: 66084, label: 'Liaison'
Query chain:
 →Find: Target Application 'sh.liaison.mobile'
`

// Shaped like UiDevice.dumpWindowHierarchy, as WalkShotsTest saves it.
const ANDROID = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="false" long-clickable="false" bounds="[0,0][1080,2424]">
    <node index="0" text="" resource-id="home.row.1" class="android.view.View" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[0,200][1080,400]">
      <node index="0" text="Invoice &amp; order" resource-id="" class="android.widget.TextView" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="false" long-clickable="false" bounds="[40,220][600,280]" />
    </node>
    <node index="1" text="" resource-id="thread.more" class="android.view.View" package="sh.liaison.mobile" content-desc="More" checkable="false" clickable="true" long-clickable="false" bounds="[960,80][1060,180]" />
    <node index="2" text="" resource-id="thread.attach" class="android.view.View" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[860,80][960,180]">
      <node index="0" text="" resource-id="" class="android.view.View" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="false" long-clickable="false" bounds="[880,100][940,160]" />
    </node>
    <node index="3" text="" resource-id="composer.input" class="android.widget.EditText" package="sh.liaison.mobile" content-desc="" hint="Message" checkable="false" clickable="true" long-clickable="true" bounds="[40,2200][900,2300]" />
    <node index="4" text="" resource-id="mute" class="android.view.View" package="sh.liaison.mobile" content-desc="" checkable="true" clickable="true" long-clickable="false" bounds="[900,600][1040,680]" />
    <node index="5" text="" resource-id="gone" class="android.view.View" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[0,0][0,0]" />
  </node>
  <node index="2" text="" resource-id="" class="android.webkit.WebView" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[0,300][1080,2100]">
    <node index="0" text="" resource-id="" class="android.widget.EditText" package="sh.liaison.mobile" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[100,400][900,460]" />
  </node>
  <node index="1" text="" resource-id="com.android.systemui:id/back" class="android.widget.ImageView" package="com.android.systemui" content-desc="" checkable="false" clickable="true" long-clickable="false" bounds="[0,2300][200,2424]" />
</hierarchy>`

describe("native accessibility label audit (S20)", () => {
  test("iOS: parses the element subtree and stops at the next section", () => {
    const roots = parseIosDebugDescription(IOS)
    expect(roots).toHaveLength(1)
    const window = roots[0]?.children[0]
    expect(window?.kind).toBe("Window")
    expect(window?.children[0]?.children.map((c) => c.id)).toContain("row-1")
  })

  test("iOS: a control with no label, or an SF Symbol name for one, is reported; keyboards, web views, empty frames and the parts inside a labelled control are not", () => {
    const audit = auditIos(IOS)
    expect(audit.unlabelled.map((u) => [u.id, u.reason])).toEqual([
      ["thread-more", "no label"],
      ["thread-share", "symbol name"],
      ["search", "no label"],
      ["row-2", "no label"],
    ])
    // Back, more, share, compose, composer, search, two cells, the toggle row, the segmented
    // control and its segment, the text view, the cell and its field: the hidden button, the
    // compose item's inner button, the toggle's inner switch and the keyboard are not counted.
    expect(audit.controls).toBe(14)
  })

  test("Android: a clickable or checkable node of the app with no text, description or hint, its own or a child's, is reported; a web view is not", () => {
    const audit = auditAndroid(ANDROID)
    expect(audit.unlabelled.map((u) => u.id)).toEqual(["thread.attach", "mute"])
    // The row (child text), more, attach, the field (hint), mute; the empty node and the system bar are skipped.
    expect(audit.controls).toBe(5)
  })

  test("symbol names are dotted lowercase words or known glyph names, never words a person reads", () => {
    expect(isSymbolName("ellipsis.circle")).toBe(true)
    expect(isSymbolName("xmark")).toBe(true)
    expect(isSymbolName("Share")).toBe(false)
    expect(isSymbolName("Mark as done")).toBe(false)
    expect(isSymbolName("v2.0")).toBe(false)
  })
})
