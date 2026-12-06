//! Logoff and shutdown save like a close.
//!
//! Before the session ends, Windows asks each top-level window with `WM_QUERYENDSESSION`, and
//! ends the process soon after the windows answer `WM_ENDSESSION`. Tao handles neither for the
//! app, so native code subclasses the main window: the question starts the close-time save and
//! waits for it, briefly and while dispatching messages so the webview can save, then lets the
//! session end. A logoff that was cancelled (`WM_ENDSESSION` with `FALSE`) is reported too, so
//! the window can resume as it was. Sleep is not a session end and needs nothing.

use std::time::{Duration, Instant};

use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, PostQuitMessage, TranslateMessage, MSG, PM_REMOVE,
    WM_ENDSESSION, WM_NCDESTROY, WM_QUERYENDSESSION, WM_QUIT,
};

const SUBCLASS_ID: usize = 0x4b6f_7365;

/// Called with `true` when the session is about to end, `false` when that end was cancelled.
type Handler = Box<dyn Fn(bool)>;

/// Calls `handler` on the main thread when the session is about to end or that end is cancelled.
pub fn watch(window: &WebviewWindow, handler: impl Fn(bool) + 'static) {
    if let Ok(hwnd) = window.hwnd() {
        install(hwnd.0, Box::new(handler));
    }
}

fn install(window: HWND, handler: Handler) -> bool {
    let data = Box::into_raw(Box::new(handler));
    // SAFETY: `data` lives until the subclass is removed at WM_NCDESTROY, which frees it.
    let installed =
        unsafe { SetWindowSubclass(window, Some(on_message), SUBCLASS_ID, data as usize) };
    if installed == 0 {
        // SAFETY: the subclass was not installed, so nothing else holds `data`.
        drop(unsafe { Box::from_raw(data) });
    }
    installed != 0
}

unsafe extern "system" fn on_message(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let handler = data as *const Handler;
    match message {
        WM_QUERYENDSESSION => (*handler)(true),
        WM_ENDSESSION if wparam == 0 => (*handler)(false),
        WM_NCDESTROY => {
            RemoveWindowSubclass(window, Some(on_message), SUBCLASS_ID);
            drop(Box::from_raw(data as *mut Handler));
        }
        _ => {}
    }
    // The default answers `TRUE` to the question: Komori never holds up a logoff.
    DefSubclassProc(window, message, wparam, lparam)
}

/// Dispatches the main thread's messages until `done` or `limit` passes; a quit message posted
/// meanwhile is posted again for the event loop.
pub(crate) fn pump_until(done: impl Fn() -> bool, limit: Duration) {
    let start = Instant::now();
    while !done() && start.elapsed() < limit {
        // SAFETY: a zeroed MSG is a valid out buffer; messages are this thread's own.
        let mut message: MSG = unsafe { std::mem::zeroed() };
        let mut idle = true;
        while unsafe { PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0 {
            idle = false;
            if message.message == WM_QUIT {
                unsafe { PostQuitMessage(message.wParam as i32) };
                return;
            }
            unsafe {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            if done() {
                return;
            }
        }
        if idle {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, rc::Rc};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, PostMessageW, SendMessageW, WM_APP,
    };

    fn test_window() -> HWND {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: a hidden top-level window of a system class, destroyed by the test.
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                10,
                10,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!window.is_null());
        window
    }

    #[test]
    fn the_session_end_question_runs_the_save_and_lets_the_session_end() {
        let window = test_window();
        let calls = Rc::new(RefCell::new(Vec::new()));
        let seen = calls.clone();
        assert!(install(
            window,
            Box::new(move |ending| seen.borrow_mut().push(ending))
        ));
        // Messages sent to this test window only: nothing logs off.
        let answer = unsafe { SendMessageW(window, WM_QUERYENDSESSION, 0, 0) };
        assert_eq!(answer, 1, "the session may end");
        assert_eq!(*calls.borrow(), [true]);
        // A cancelled end is reported; a real one needs nothing more.
        unsafe { SendMessageW(window, WM_ENDSESSION, 0, 0) };
        unsafe { SendMessageW(window, WM_ENDSESSION, 1, 0) };
        assert_eq!(*calls.borrow(), [true, false]);
        unsafe { DestroyWindow(window) };
        // The handler is freed with the window.
        assert_eq!(Rc::strong_count(&calls), 1);
    }

    #[test]
    fn waiting_for_the_save_dispatches_messages_until_done_or_the_limit() {
        let window = test_window();
        let done = Rc::new(RefCell::new(false));
        let mark = done.clone();
        assert!(install(
            window,
            Box::new(move |_| *mark.borrow_mut() = true)
        ));
        // The save finishing arrives as a message, which only the wait dispatches.
        unsafe { PostMessageW(window, WM_APP, 0, 0) };
        unsafe { PostMessageW(window, WM_ENDSESSION, 0, 0) };
        let start = Instant::now();
        pump_until(|| *done.borrow(), Duration::from_secs(10));
        assert!(*done.borrow());
        assert!(start.elapsed() < Duration::from_secs(5));
        let start = Instant::now();
        pump_until(|| false, Duration::from_millis(60));
        assert!(start.elapsed() >= Duration::from_millis(60));
        unsafe { DestroyWindow(window) };
    }
}
