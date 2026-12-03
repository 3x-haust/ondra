#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Frame {
    fn same(self, o: Frame) -> bool {
        (self.x - o.x).abs() <= 1.0 && (self.y - o.y).abs() <= 1.0 && (self.w - o.w).abs() <= 1.0 && (self.h - o.h).abs() <= 1.0
    }
    fn near(self, o: Frame) -> bool {
        (self.x - o.x).abs() <= 2.0 && (self.y - o.y).abs() <= 2.0 && (self.w - o.w).abs() <= 2.0 && (self.h - o.h).abs() <= 2.0
    }
    fn centre_in(self, s: Frame) -> bool {
        let (cx, cy) = (self.x + self.w / 2.0, self.y + self.h / 2.0);
        cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h
    }
}

pub const SETTLE_MS: u64 = 1500;

pub fn squeezed_onto_stage(intent: Frame, now: Frame, screen: Frame) -> bool {
    let smaller = now.w < intent.w - 1.0 || now.h < intent.h - 1.0;
    let grew = now.w > intent.w + 1.0 || now.h > intent.h + 1.0;
    let left = now.x - screen.x;
    let right = (screen.x + screen.w) - (now.x + now.w);
    smaller && !grew && left >= 24.0 && (left - right).abs() <= 3.0
}

pub fn tiled(now: Frame, visible: Frame) -> bool {
    let (x, y, w, h) = (visible.x, visible.y, visible.w, visible.h);
    let (hw, hh) = (w / 2.0, h / 2.0);
    [
        Frame { x, y, w, h },
        Frame { x, y, w: hw, h },
        Frame { x: x + hw, y, w: hw, h },
        Frame { x, y: y + hh, w, h: hh },
        Frame { x, y, w, h: hh },
        Frame { x, y: y + hh, w: hw, h: hh },
        Frame { x: x + hw, y: y + hh, w: hw, h: hh },
        Frame { x, y, w: hw, h: hh },
        Frame { x: x + hw, y, w: hw, h: hh },
    ]
    .iter()
    .any(|t| now.near(*t))
}

pub fn undo(intent: Frame, now: Frame, screen: Frame, visible: Frame, arriving: bool) -> bool {
    if now.same(intent) {
        return false;
    }
    if !intent.centre_in(screen) {
        return false;
    }
    if squeezed_onto_stage(intent, now, screen) {
        return true;
    }
    arriving && !tiled(now, visible)
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{undo, Frame, SETTLE_MS};
    use objc2::{class, msg_send, runtime::AnyObject};
    use objc2_foundation::NSRect;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Manager};

    struct Held {
        intent: Option<Frame>,
        restoring: bool,
        arrived: Option<Instant>,
        before: Option<(Frame, Instant)>,
    }
    static HELD: Mutex<Held> = Mutex::new(Held { intent: None, restoring: false, arrived: None, before: None });

    const FULL_SCREEN: usize = 1 << 14;

    fn frame(r: NSRect) -> Frame {
        Frame { x: r.origin.x, y: r.origin.y, w: r.size.width, h: r.size.height }
    }

    struct Seen {
        now: Frame,
        live: bool,
        full: bool,
        screen: Option<(Frame, Frame)>,
        active: bool,
        mouse: bool,
    }

    fn look(app: &AppHandle) -> Option<Seen> {
        let win = app.get_window("main")?;
        let ns = win.ns_window().ok()?;
        let ns = unsafe { (ns as *mut AnyObject).as_ref() }?;
        unsafe {
            let now: NSRect = msg_send![ns, frame];
            let live: bool = msg_send![ns, inLiveResize];
            let style: usize = msg_send![ns, styleMask];
            let screen: *mut AnyObject = msg_send![ns, screen];
            let screen = screen.as_ref().map(|s| {
                let f: NSRect = msg_send![s, frame];
                let v: NSRect = msg_send![s, visibleFrame];
                (frame(f), frame(v))
            });
            let nsapp: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let active: bool = nsapp.as_ref().map(|a| msg_send![a, isActive]).unwrap_or(true);
            let buttons: usize = msg_send![class!(NSEvent), pressedMouseButtons];
            Some(Seen { now: frame(now), live, full: style & FULL_SCREEN != 0, screen, active, mouse: buttons != 0 })
        }
    }

    pub fn on_change(app: &AppHandle) {
        let Some(s) = look(app) else { return };
        let mut held = HELD.lock().unwrap();
        if held.restoring || s.full {
            return;
        }
        let Some(intent) = held.intent else {
            held.intent = Some(s.now);
            return;
        };
        if s.live || (s.mouse && s.active) {
            held.intent = Some(s.now);
            held.before = None;
            return;
        }
        if !s.active {
            return;
        }
        let arriving = held.arrived.is_some_and(|t| t.elapsed() < Duration::from_millis(SETTLE_MS));
        match s.screen {
            Some((screen, visible)) if undo(intent, s.now, screen, visible, arriving) => {
                held.restoring = true;
                held.arrived = None;
                drop(held);
                put_back(app, intent);
            }
            _ => {
                if !intent.same(s.now) {
                    held.before = Some((intent, Instant::now()));
                }
                held.intent = Some(s.now);
            }
        }
    }

    pub fn on_focus(app: &AppHandle, focused: bool) {
        if !focused {
            return;
        }
        HELD.lock().unwrap().arrived = Some(Instant::now());
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(350));
            let back = app.clone();
            let _ = app.run_on_main_thread(move || {
                let Some(s) = look(&back) else { return };
                let mut held = HELD.lock().unwrap();
                let settle = Duration::from_millis(SETTLE_MS);
                let intent = match held.before {
                    Some((f, t)) if t.elapsed() < settle => f,
                    _ => match held.intent {
                        Some(f) => f,
                        None => return,
                    },
                };
                if held.restoring || s.full || s.live || s.mouse || !s.active {
                    return;
                }
                if let Some((screen, visible)) = s.screen {
                    if undo(intent, s.now, screen, visible, true) {
                        held.restoring = true;
                        held.arrived = None;
                        held.before = None;
                        held.intent = Some(intent);
                        drop(held);
                        put_back(&back, intent);
                    }
                }
            });
        });
    }

    fn put_back(app: &AppHandle, intent: Frame) {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            let back = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = back.get_window("main") {
                    if let Ok(ns) = win.ns_window() {
                        if let Some(ns) = unsafe { (ns as *mut AnyObject).as_ref() } {
                            let live: bool = unsafe { msg_send![ns, inLiveResize] };
                            if !live {
                                let r = NSRect::new(
                                    objc2_foundation::NSPoint::new(intent.x, intent.y),
                                    objc2_foundation::NSSize::new(intent.w, intent.h),
                                );
                                let _: () = unsafe { msg_send![ns, setFrame: r, display: true] };
                            }
                        }
                    }
                }
                HELD.lock().unwrap().restoring = false;
            });
        });
    }
}

#[cfg(target_os = "macos")]
pub use mac::{on_change, on_focus};

#[cfg(not(target_os = "macos"))]
pub fn on_change(_app: &tauri::AppHandle) {}
#[cfg(not(target_os = "macos"))]
pub fn on_focus(_app: &tauri::AppHandle, _focused: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Frame = Frame { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 };
    const VISIBLE: Frame = Frame { x: 0.0, y: 0.0, w: 1512.0, h: 949.0 };
    const CHOSEN: Frame = Frame { x: 161.0, y: 0.0, w: 1291.0, h: 949.0 };

    #[test]
    fn undoes_the_stage_fit() {
        assert!(squeezed_onto_stage(CHOSEN, Frame { x: 214.0, y: 0.0, w: 1084.0, h: 949.0 }, SCREEN));
        assert!(undo(CHOSEN, Frame { x: 214.0, y: 0.0, w: 1084.0, h: 949.0 }, SCREEN, VISIBLE, false));
    }

    #[test]
    fn undoes_a_move_on_coming_back() {
        let moved = Frame { x: 44.0, ..CHOSEN };
        assert!(undo(CHOSEN, moved, SCREEN, VISIBLE, true));
        assert!(undo(Frame { x: 44.0, ..CHOSEN }, CHOSEN, SCREEN, VISIBLE, true));
    }

    #[test]
    fn keeps_a_move_made_while_in_front() {
        assert!(!undo(CHOSEN, Frame { x: 110.0, ..CHOSEN }, SCREEN, VISIBLE, false));
    }

    #[test]
    fn keeps_what_the_user_did() {
        for t in [
            Frame { x: 0.0, y: 0.0, w: 756.0, h: 949.0 },
            Frame { x: 756.0, y: 474.5, w: 756.0, h: 474.5 },
            Frame { x: 0.0, y: 0.0, w: 1512.0, h: 949.0 },
        ] {
            assert!(tiled(t, VISIBLE));
            assert!(!undo(CHOSEN, t, SCREEN, VISIBLE, true));
        }
        assert!(!squeezed_onto_stage(CHOSEN, Frame { x: 161.0, y: 0.0, w: 1100.0, h: 949.0 }, SCREEN));
        assert!(!squeezed_onto_stage(CHOSEN, Frame { x: 10.0, y: 0.0, w: 1492.0, h: 900.0 }, SCREEN));
        assert!(!undo(CHOSEN, CHOSEN, SCREEN, VISIBLE, true));
    }

    #[test]
    fn keeps_another_display() {
        let right = Frame { x: 1512.0, y: 0.0, w: 1920.0, h: 1200.0 };
        let there = Frame { x: 1600.0, y: 0.0, w: 1291.0, h: 949.0 };
        assert!(!undo(CHOSEN, there, right, right, true));
    }

    #[test]
    fn on_a_second_screen_too() {
        let right = Frame { x: 1512.0, y: 0.0, w: 1920.0, h: 1200.0 };
        let chosen = Frame { x: 1600.0, y: 0.0, w: 1800.0, h: 1100.0 };
        assert!(squeezed_onto_stage(chosen, Frame { x: 1512.0 + 200.0, y: 0.0, w: 1520.0, h: 1100.0 }, right));
        assert!(undo(chosen, Frame { x: 1512.0 + 200.0, y: 0.0, w: 1520.0, h: 1100.0 }, right, right, false));
    }
}
