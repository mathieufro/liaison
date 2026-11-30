// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE WEBVIEW'S MEDIA PERMISSIONS: the person is always asked, exactly once.
//
// Dictation records the microphone, and a call publishes the microphone, the
// camera and a shared screen, all through the page's getUserMedia /
// getDisplayMedia.
//
// macOS: the system asks. macOS TCC prompts the first time the app uses the
// microphone or the camera (the Info.plist strings), and a "no" there stays a
// no in System Settings. Without an answer from the shell, WKWebView would add
// its own "allow tauri://localhost to use your microphone" sheet on top of it,
// so the app's own page gets the shell's yes and the OS prompt is the one
// prompt.
//
// Windows and Linux: nothing in the OS asks per app at the moment of use
// (Windows' privacy switches are settings, WebKitGTK has no system prompt), so
// the engine's own prompt (WebView2 per origin, WebKitGTK's permission request)
// IS the consent. The shell keeps it: the engine's default, never a silent yes.
//
// Only the app's own page can get the yes: the main window's document on the
// app origin (`server_listeners::APP_ORIGIN`). Anything else (a navigation
// that left the app, an unknown origin) gets the engine's default, which
// keeps its own prompt. App screens run in sandboxed frames inside that page
// and get no device anyway: the page's Permissions-Policy names `self` only.
//
// SCREEN SHARE ON macOS (spike T0.7, OPEN-6): WKWebView never routes
// getDisplayMedia through this delegate (WKMediaCaptureType has no display
// case); macOS asks for screen recording itself.

use tauri::webview::{PermissionKind, PermissionResponse};

/// Whether `url` is the app's own page (the shell's origin, any path).
pub fn is_app_page(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let origin = parsed.origin().ascii_serialization();
    // `tauri://localhost` is an opaque origin to the URL standard ("null"),
    // so it is compared by scheme and host.
    let own = format!("{}://{}", parsed.scheme(), parsed.host_str().unwrap_or(""));
    origin == crate::server_listeners::APP_ORIGIN || own == crate::server_listeners::APP_ORIGIN
}

/// Whether the OS itself asks the person before the app may use a device.
const OS_ASKS: bool = cfg!(target_os = "macos");

/// The shell's answer for one request from the page at `url`.
pub fn decide(kind: PermissionKind, url: &str) -> PermissionResponse {
    decide_with(kind, url, OS_ASKS)
}

/// The answer, given whether the OS prompts on its own (`os_asks`): a yes only
/// for the app's own page where the OS still asks, else the engine's prompt.
fn decide_with(kind: PermissionKind, url: &str, os_asks: bool) -> PermissionResponse {
    if !os_asks || !is_app_page(url) {
        return PermissionResponse::Default;
    }
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => {
            PermissionResponse::Allow
        }
        _ => PermissionResponse::Default,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(response: PermissionResponse) -> bool {
        matches!(response, PermissionResponse::Allow)
    }

    #[test]
    fn where_the_os_asks_the_apps_own_page_gets_the_microphone_camera_and_screen() {
        let page = format!("{}/threads/abc", crate::server_listeners::APP_ORIGIN);
        assert!(is_app_page(&page));
        assert!(allowed(decide_with(PermissionKind::Microphone, &page, true)));
        assert!(allowed(decide_with(PermissionKind::Camera, &page, true)));
        assert!(allowed(decide_with(PermissionKind::DisplayCapture, &page, true)));
    }

    #[test]
    fn where_the_os_does_not_ask_the_engines_prompt_stays() {
        let page = format!("{}/threads/abc", crate::server_listeners::APP_ORIGIN);
        for kind in [
            PermissionKind::Microphone,
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
        ] {
            assert!(matches!(
                decide_with(kind, &page, false),
                PermissionResponse::Default
            ));
        }
    }

    #[test]
    fn this_build_says_yes_only_on_macos() {
        let page = format!("{}/", crate::server_listeners::APP_ORIGIN);
        assert_eq!(
            allowed(decide(PermissionKind::Camera, &page)),
            cfg!(target_os = "macos")
        );
    }

    #[test]
    fn other_kinds_keep_the_engines_default() {
        let page = format!("{}/", crate::server_listeners::APP_ORIGIN);
        assert!(matches!(
            decide_with(PermissionKind::Geolocation, &page, true),
            PermissionResponse::Default
        ));
        assert!(matches!(
            decide_with(PermissionKind::ClipboardRead, &page, true),
            PermissionResponse::Default
        ));
    }

    #[test]
    fn a_page_off_the_app_origin_keeps_the_engines_prompt() {
        for url in [
            "https://example.com/",
            "http://localhost:5173/",
            "liaison-frame://app/",
            "not a url",
        ] {
            assert!(!is_app_page(url), "{url}");
            assert!(matches!(
                decide_with(PermissionKind::Microphone, url, true),
                PermissionResponse::Default
            ));
        }
    }
}
