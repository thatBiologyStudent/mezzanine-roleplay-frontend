//! Moving the frameless Windows window by its header rows (WindowTitleBar.tsx).
//!
//! Tauri's own `start_dragging` marks a drag as running and only clears that mark when Windows reports a
//! finished move. When the page is busy (right after launch, after switching chats) the request can arrive
//! after the mouse button was already released; Windows then never starts a move, the mark is never cleared
//! and every later drag is ignored. This asks Windows directly, only while the button is really held, and
//! keeps no state that could get stuck.

#[tauri::command]
pub fn window_drag(window: tauri::WebviewWindow) {
  #[cfg(windows)]
  {
    let Ok(hwnd) = window.hwnd() else { return };
    let raw = hwnd.0 as isize;
    let _ = window.run_on_main_thread(move || unsafe { begin_move(raw) });
  }
  #[cfg(not(windows))]
  let _ = window;
}

#[cfg(windows)]
unsafe fn begin_move(raw: isize) {
  use windows_sys::Win32::Foundation::POINT;
  use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON};
  use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, PostMessageW, HTCAPTION, SM_SWAPBUTTON, WM_NCLBUTTONDOWN,
  };

  unsafe {
    // The primary button is the right one when the mouse buttons are swapped.
    let primary = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
    if (GetAsyncKeyState(primary as i32) as u16) & 0x8000 == 0 {
      return; // already released: starting a move now would do nothing
    }
    let mut pt = POINT { x: 0, y: 0 };
    if GetCursorPos(&mut pt) == 0 {
      return;
    }
    let lparam = (((pt.y as u16 as u32) << 16) | (pt.x as u16 as u32)) as isize;
    ReleaseCapture();
    PostMessageW(raw as _, WM_NCLBUTTONDOWN, HTCAPTION as usize, lparam);
  }
}
