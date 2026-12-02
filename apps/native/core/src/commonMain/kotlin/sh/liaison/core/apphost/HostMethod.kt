// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

/**
 * What a host call may reach on the device (the App Store 4.7.2 guard, rule 3): Liaison's own
 * service calls and browser-equivalent, user-initiated chrome, and nothing else. No class here
 * reaches a device capability (camera, microphone, location, contacts, photo library reads,
 * biometrics, push, Bluetooth, health, motion); `HostMethodTest` fails if one is added.
 */
enum class HostCapability(val wire: String) {
    /** A call to the bound Liaison server, under the person's session and this app's limits. */
    LIAISON_API("liaison-api"),

    /** Moving inside Liaison, or opening a declared web page in the system browser. */
    NAVIGATION("navigation"),

    /**
     * The host's own chrome: a toast, a dialog the host draws, the open-record marker, the tab
     * label, and the app's own few strings the host keeps for it (host API 1.6 storage).
     */
    UI_CHROME("ui-chrome"),

    /** Bytes the host fetched, shown or shared by the system viewer / share sheet. */
    FILE_OUT("file-out"),

    /** Writing text to the clipboard after a user gesture. */
    CLIPBOARD_WRITE("clipboard-write"),
}

/**
 * Every call an add-on's frame may make: the web host's `FRAME_METHODS`
 * (apps/web/src/app-frame/protocol.ts), in the same order, each with its one capability class.
 * A call outside this table is answered `unsupported` and never run. `HostMethodTest` reads
 * protocol.ts and fails when the two lists differ.
 */
enum class HostMethod(val wire: String, val capability: HostCapability) {
    FETCH("fetch", HostCapability.LIAISON_API),
    INVOKE_TOOL("invokeTool", HostCapability.LIAISON_API),
    OPEN_CONNECT("openConnect", HostCapability.NAVIGATION),
    OPEN_CONNECT_DIALOG("openConnectDialog", HostCapability.UI_CHROME),
    FETCH_BLOB("fetchBlob", HostCapability.LIAISON_API),
    NAVIGATE("navigate", HostCapability.NAVIGATION),
    OPEN_TAB("openTab", HostCapability.NAVIGATION),
    TOAST("toast", HostCapability.UI_CHROME),
    SET_OPEN_RECORD("setOpenRecord", HostCapability.UI_CHROME),
    OPEN_FILE("openFile", HostCapability.FILE_OUT),
    LIST_DOCUMENT_TEMPLATES("listDocumentTemplates", HostCapability.LIAISON_API),
    PRINT_DOCUMENTS("printDocuments", HostCapability.LIAISON_API),
    LIST_MY_APPROVALS("listMyApprovals", HostCapability.LIAISON_API),
    DECIDE_APPROVAL("decideApproval", HostCapability.UI_CHROME),
    EDIT_APPROVAL("editApproval", HostCapability.LIAISON_API),
    OPEN_EXTERNAL("openExternal", HostCapability.NAVIGATION),
    OPEN_RECORD("openRecord", HostCapability.NAVIGATION),
    OPEN_APPROVALS("openApprovals", HostCapability.NAVIGATION),

    // Host API 1.6 (docs/app-sandbox.md). On the phone `notify` and `closeTab` are answered;
    // the others are answered `unsupported` (named, so the SDK falls back) until the native
    // container draws them.
    CONFIRM("confirm", HostCapability.UI_CHROME),
    OPEN_BLOB("openBlob", HostCapability.FILE_OUT),
    OPEN_PAGE("openPage", HostCapability.NAVIGATION),
    STORAGE_GET("storageGet", HostCapability.UI_CHROME),
    STORAGE_SET("storageSet", HostCapability.UI_CHROME),
    STORAGE_REMOVE("storageRemove", HostCapability.UI_CHROME),
    STORAGE_KEYS("storageKeys", HostCapability.UI_CHROME),
    COPY_TEXT("copyText", HostCapability.CLIPBOARD_WRITE),
    NOTIFY("notify", HostCapability.UI_CHROME),
    TAB_LABEL("tabLabel", HostCapability.UI_CHROME),
    CLOSE_TAB("closeTab", HostCapability.UI_CHROME),
    ;

    companion object {
        private val byWire = entries.associateBy { it.wire }

        /** The method a frame named, or null (answered `unsupported`). */
        fun fromWire(name: String): HostMethod? = byWire[name]
    }
}
