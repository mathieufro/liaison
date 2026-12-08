// SPDX-License-Identifier: FSL-1.1-ALv2
//
// STALL RECOVERY: THE WEBVIEW'S NETWORK STATE THROWN AWAY WHEN IT GOES STALE.
//
// What this is for. After the OS paused the app under memory pressure, a
// window sat on "Reconnecting…" for as long as it stayed open: the page's
// requests left and never came back (each one ended by its own timeout), while
// the server answered every other client in milliseconds and the machine's own
// network was fine. The webview's network process still held the connections
// it had before the pause, and every new request queued on them. Only a quit
// and relaunch, which starts a new network process, brought the window back.
//
// So the shell does that itself, without the person:
//
// 1. A TRIGGER. The page reports a stall (`network_stalled`, from apps/web
//    lib/network-stall.ts: several requests or socket attempts timed out in a
//    short window while the browser believed it was online); the process
//    woke from a sleep or a pause (`watch_resume`: the wall clock jumped past
//    its tick); or a reload of a build that rendered before did not render
//    (served_shell.rs).
// 2. A PROBE on a FRESH connection, from Rust, outside the webview: a client
//    built for this one request asks the server's `/api/health`. Any HTTP
//    answer means the server is reachable from this machine, so a stall in
//    the webview is the webview's own; no answer means the machine is
//    offline, and nothing is reset (the page already says it is offline and
//    reconnects when the network returns).
// 3. A RESET of the webview's network state: on macOS the website data
//    store's network process is terminated (WebKit's
//    `_terminateNetworkProcess`, checked with `respondsToSelector:` first).
//    WebKit starts a new one at the next load. Requests in flight fail at
//    once instead of waiting out their timeouts, and the page's own retries
//    and the socket's reconnect go out on new connections. The session
//    survives: the refresh token is in the shell's store, the access token
//    in page memory, and nothing here touches cookies or storage.
// 4. THE LAST RESORT. A page that still reports a stall after a reset (past
//    RESET_COOLDOWN, within ESCALATE_WITHIN of it) gets the app relaunched, as
//    a person would have done, but only when the page says nothing would be
//    lost (no draft, no upload); otherwise the network process is reset again.
//
// Calm UI: nothing here shows anything. The page keeps its existing
// "reconnecting" state while it waits; a reset only shortens that wait.
//
// Platforms. The reset exists on macOS only (WebView2 and WebKitGTK expose no
// equivalent); elsewhere every trigger ends at the probe with a log line.

use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager, Runtime};

/// How long the probe waits for the server's answer.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// The fewest seconds between two resets: the requests a reset fails, and the
/// stall reports they cause, must not read as a stall of the new process.
pub const RESET_COOLDOWN: Duration = Duration::from_secs(90);
/// A stall reported this soon after a reset (and past RESET_COOLDOWN) means
/// the reset did not help: the next step is the relaunch.
pub const ESCALATE_WITHIN: Duration = Duration::from_secs(10 * 60);
/// How often the resume watcher reads the wall clock.
pub const RESUME_TICK: Duration = Duration::from_secs(5);
/// A wall-clock jump this much longer than the tick is a sleep or a pause.
pub const RESUME_GAP: Duration = Duration::from_secs(60);
/// After a resume the network may still be coming up (Wi-Fi, a VPN): the
/// probe is tried this many times, RESUME_PROBE_SPACING apart.
pub const RESUME_PROBE_ATTEMPTS: u32 = 6;
pub const RESUME_PROBE_SPACING: Duration = Duration::from_secs(5);

/// What started a recovery.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// The page's requests keep timing out. `unsaved`: the page holds work a
    /// relaunch would lose.
    Stalled { unsaved: bool },
    /// The process woke from a sleep or a pause.
    Resumed,
    /// A reload of a build that rendered before never rendered.
    BlankReload,
}

/// What to do about a trigger, once the probe answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Leave everything as it is, and why (logged).
    Nothing(&'static str),
    /// Terminate the webview's network process.
    ResetNetwork,
    /// Relaunch the app (the reset did not help and nothing would be lost).
    Relaunch,
}

/// The recovery's memory: when the network state was last reset. Pure, so
/// the whole decision is tested without a webview.
#[derive(Debug, Default)]
pub struct Ladder {
    last_reset: Option<SystemTime>,
}

impl Ladder {
    /// How long ago the last reset was; None when there was none, or it is
    /// recorded in the future (a clock set back).
    fn since_reset(&self, now: SystemTime) -> Option<Duration> {
        self.last_reset.and_then(|at| now.duration_since(at).ok())
    }

    /// True while a reset is too recent to judge: no probe, no step.
    pub fn cooling_down(&self, now: SystemTime) -> bool {
        self.since_reset(now)
            .is_some_and(|age| age < RESET_COOLDOWN)
    }

    /// The step for `trigger`, given whether the server answered the probe
    /// and whether this platform can reset the network process. A reset or a
    /// relaunch is recorded as done.
    pub fn decide(
        &mut self,
        trigger: Trigger,
        reachable: bool,
        can_reset: bool,
        now: SystemTime,
    ) -> Step {
        if !reachable {
            return Step::Nothing("unreachable");
        }
        if !can_reset {
            return Step::Nothing("unsupported");
        }
        if self.cooling_down(now) {
            return Step::Nothing("cooldown");
        }
        let reset_did_not_help = self
            .since_reset(now)
            .is_some_and(|age| age < ESCALATE_WITHIN);
        if let Trigger::Stalled { unsaved: false } = trigger {
            if reset_did_not_help {
                return Step::Relaunch;
            }
        }
        self.last_reset = Some(now);
        Step::ResetNetwork
    }
}

/// How long the process was away, when the wall clock moved from `before`
/// to `now` across one `tick` by more than `tick + RESUME_GAP`: a sleep or a
/// pause. A clock set back is no resume.
pub fn resumed_after(before: SystemTime, now: SystemTime, tick: Duration) -> Option<Duration> {
    let elapsed = now.duration_since(before).ok()?;
    (elapsed > tick + RESUME_GAP).then_some(elapsed)
}

/// The server's health route, the probe's target.
pub fn probe_url(server: &str) -> String {
    format!("{}/api/health", server.trim_end_matches('/'))
}

/// The app's recovery state.
#[derive(Default)]
pub struct NetworkRecovery {
    ladder: Mutex<Ladder>,
    /// One recovery at a time: triggers that arrive while one runs are
    /// dropped (it already covers them).
    running: tokio::sync::Mutex<()>,
}

/// Whether the server answers on a connection made for this request alone.
/// Any HTTP status counts: an answer is an answer.
pub async fn probe(server: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return false;
    };
    client.get(probe_url(server)).send().await.is_ok()
}

/// Starts a recovery for `trigger` in the background.
pub fn kick<R: Runtime>(app: &AppHandle<R>, trigger: Trigger) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { recover(&app, trigger).await });
}

async fn recover<R: Runtime>(app: &AppHandle<R>, trigger: Trigger) {
    let Some(state) = app.try_state::<NetworkRecovery>() else {
        return;
    };
    let Ok(_one_at_a_time) = state.running.try_lock() else {
        return;
    };
    if state
        .ladder
        .lock()
        .map_or(true, |ladder| ladder.cooling_down(SystemTime::now()))
    {
        return;
    }
    let Some(server) = crate::sidecar::resolve_base_url(app) else {
        return;
    };
    let attempts = match trigger {
        Trigger::Resumed => RESUME_PROBE_ATTEMPTS,
        _ => 1,
    };
    let mut reachable = false;
    for attempt in 0..attempts {
        if attempt > 0 {
            tokio::time::sleep(RESUME_PROBE_SPACING).await;
        }
        if probe(&server).await {
            reachable = true;
            break;
        }
    }
    let step = match state.ladder.lock() {
        Ok(mut ladder) => ladder.decide(trigger, reachable, can_reset(), SystemTime::now()),
        Err(_) => return,
    };
    let host = crate::servers::host_of(&server);
    match step {
        Step::Nothing(why) => {
            eprintln!("liaison: network recovery ({trigger:?}) for {host}: nothing to do ({why})");
        }
        Step::ResetNetwork => {
            eprintln!(
                "liaison: network recovery ({trigger:?}): {host} answers a fresh connection, resetting the webview's network process"
            );
            reset_network(app);
        }
        Step::Relaunch => {
            eprintln!(
                "liaison: network recovery ({trigger:?}): still stalled after a reset while {host} answers, relaunching"
            );
            // Through the exit path, so `stop_local_work` runs (main.rs).
            app.request_restart();
        }
    }
}

/// Whether this platform's webview can have its network process reset.
#[cfg(target_os = "macos")]
pub fn can_reset() -> bool {
    use objc2::runtime::AnyClass;
    use objc2::sel;
    AnyClass::get(c"WKWebsiteDataStore")
        .is_some_and(|class| class.responds_to(sel!(_terminateNetworkProcess)))
}

#[cfg(not(target_os = "macos"))]
pub fn can_reset() -> bool {
    false
}

/// Terminates the main webview's network process (macOS).
fn reset_network<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window(crate::tray::MAIN_WINDOW) {
        let _ = window.with_webview(|webview| {
            // SAFETY: with_webview runs on the main thread with the live
            // WKWebView; the selector is checked before it is sent.
            unsafe { terminate_network_process(webview.inner()) };
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
unsafe fn terminate_network_process(webview: *mut std::ffi::c_void) {
    use objc2::runtime::{AnyObject, Sel};
    use objc2::{msg_send, sel};
    let webview = webview as *mut AnyObject;
    if webview.is_null() {
        return;
    }
    let configuration: *mut AnyObject = msg_send![webview, configuration];
    if configuration.is_null() {
        return;
    }
    // The configuration is a copy, but it names the webview's own data store.
    let store: *mut AnyObject = msg_send![configuration, websiteDataStore];
    if store.is_null() {
        return;
    }
    let terminate: Sel = sel!(_terminateNetworkProcess);
    let supported: bool = msg_send![store, respondsToSelector: terminate];
    if !supported {
        return;
    }
    let _: () = msg_send![store, _terminateNetworkProcess];
}

/// Watches the wall clock for a sleep or a pause of the process and starts a
/// recovery after one: the connections the webview held before it are the
/// ones that go stale.
pub fn watch_resume<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut before = SystemTime::now();
        loop {
            tokio::time::sleep(RESUME_TICK).await;
            let now = SystemTime::now();
            if let Some(away) = resumed_after(before, now, RESUME_TICK) {
                eprintln!(
                    "liaison: resumed after {} s away: checking the network",
                    away.as_secs()
                );
                kick(&app, Trigger::Resumed);
            }
            before = now;
        }
    });
}

/// The page's requests keep timing out while it believes it is online
/// (apps/web lib/network-stall.ts). `unsaved`: the page holds work a relaunch
/// would lose.
#[tauri::command]
pub fn network_stalled<R: Runtime>(app: AppHandle<R>, unsaved: bool) {
    kick(&app, Trigger::Stalled { unsaved });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(secs: u64) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000 + secs)
    }

    const STALLED: Trigger = Trigger::Stalled { unsaved: false };

    #[test]
    fn an_offline_machine_or_a_platform_without_a_reset_changes_nothing() {
        let mut ladder = Ladder::default();
        assert_eq!(
            ladder.decide(STALLED, false, true, at(0)),
            Step::Nothing("unreachable")
        );
        assert_eq!(
            ladder.decide(STALLED, true, false, at(0)),
            Step::Nothing("unsupported")
        );
        // Neither counted as a reset: the next reachable stall resets.
        assert_eq!(
            ladder.decide(STALLED, true, true, at(1)),
            Step::ResetNetwork
        );
    }

    #[test]
    fn a_stall_while_the_server_answers_resets_the_network_process() {
        for trigger in [STALLED, Trigger::Resumed, Trigger::BlankReload] {
            let mut ladder = Ladder::default();
            assert_eq!(
                ladder.decide(trigger, true, true, at(0)),
                Step::ResetNetwork
            );
        }
    }

    #[test]
    fn the_requests_a_reset_fails_never_count_as_a_new_stall() {
        let mut ladder = Ladder::default();
        assert_eq!(
            ladder.decide(STALLED, true, true, at(0)),
            Step::ResetNetwork
        );
        assert!(ladder.cooling_down(at(30)));
        assert_eq!(
            ladder.decide(STALLED, true, true, at(30)),
            Step::Nothing("cooldown")
        );
        assert_eq!(
            ladder.decide(Trigger::Resumed, true, true, at(89)),
            Step::Nothing("cooldown")
        );
        assert!(!ladder.cooling_down(at(90)));
    }

    #[test]
    fn a_stall_that_survives_a_reset_relaunches_only_when_nothing_would_be_lost() {
        let mut ladder = Ladder::default();
        assert_eq!(
            ladder.decide(STALLED, true, true, at(0)),
            Step::ResetNetwork
        );
        // Unsaved work: another reset, never a relaunch.
        assert_eq!(
            ladder.decide(Trigger::Stalled { unsaved: true }, true, true, at(120)),
            Step::ResetNetwork
        );
        // Clean page, still stalled after that reset: relaunch.
        assert_eq!(ladder.decide(STALLED, true, true, at(240)), Step::Relaunch);
    }

    #[test]
    fn only_a_page_stall_escalates_and_only_soon_after_a_reset() {
        let mut ladder = Ladder::default();
        assert_eq!(
            ladder.decide(STALLED, true, true, at(0)),
            Step::ResetNetwork
        );
        // A wake or a blank reload after a reset resets again.
        assert_eq!(
            ladder.decide(Trigger::Resumed, true, true, at(100)),
            Step::ResetNetwork
        );
        assert_eq!(
            ladder.decide(Trigger::BlankReload, true, true, at(200)),
            Step::ResetNetwork
        );
        // A stall long after the last reset is a new episode: reset first.
        assert_eq!(
            ladder.decide(STALLED, true, true, at(200 + 11 * 60)),
            Step::ResetNetwork
        );
    }

    #[test]
    fn a_clock_set_back_reads_as_no_recent_reset() {
        let mut ladder = Ladder::default();
        assert_eq!(
            ladder.decide(STALLED, true, true, at(500)),
            Step::ResetNetwork
        );
        assert!(!ladder.cooling_down(at(0)));
        assert_eq!(
            ladder.decide(STALLED, true, true, at(0)),
            Step::ResetNetwork
        );
    }

    #[test]
    fn a_wall_clock_jump_past_the_tick_is_a_resume() {
        let tick = RESUME_TICK;
        assert_eq!(resumed_after(at(0), at(5), tick), None);
        assert_eq!(resumed_after(at(0), at(64), tick), None);
        assert_eq!(
            resumed_after(at(0), at(3_600), tick),
            Some(Duration::from_secs(3_600))
        );
        // A clock set back is not a resume.
        assert_eq!(resumed_after(at(100), at(0), tick), None);
    }

    #[test]
    fn the_probe_asks_the_servers_health_route() {
        assert_eq!(
            probe_url("https://example.com/"),
            "https://example.com/api/health"
        );
        assert_eq!(
            probe_url("http://127.0.0.1:8080"),
            "http://127.0.0.1:8080/api/health"
        );
    }

    /// A probe answers true for any HTTP answer, false for no answer, and
    /// never reuses a connection (a stale one is what it must not find).
    #[test]
    fn the_probe_tells_an_answering_server_from_a_dead_address() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    let mut buffer = [0u8; 1024];
                    let _ = socket.read(&mut buffer).await;
                    let _ = socket
                        .write_all(b"HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                        .await;
                }
            });
            assert!(probe(&address).await);
            // A port nothing listens on: refused at once.
            let dead = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_address = format!("http://{}", dead.local_addr().unwrap());
            drop(dead);
            assert!(!probe(&dead_address).await);
        });
    }
}
