// macOS Dock icon menu (right-click or click-and-hold the icon): adds "New Window".
// Tauri has no API for this, so two methods are added to the app delegate it already has:
// applicationDockMenu: (what AppKit asks for the menu) and forgeNewWindow: (what the item calls).
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{class, msg_send, sel};
use std::ffi::c_void;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::OnceLock;
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();
static MENU: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

extern "C-unwind" fn dock_menu(_this: *mut AnyObject, _sel: Sel, _sender: *mut AnyObject) -> *mut c_void { MENU.load(Ordering::SeqCst) }
extern "C-unwind" fn new_window(_this: *mut AnyObject, _sel: Sel, _sender: *mut AnyObject) {
    // Off the main thread: making a window waits on the main thread, which is busy running this.
    if let Some(app) = APP.get().cloned() { std::thread::spawn(move || crate::windows::new_window(&app, None)); }
}

pub fn install(app: &AppHandle) {
    if APP.set(app.clone()).is_err() { return; }
    unsafe {
        let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![ns_app, delegate];
        if delegate.is_null() { return; }
        let cls: *const AnyClass = msg_send![delegate, class];
        let cls = cls as *mut AnyClass;
        let menu_imp: Imp = std::mem::transmute(dock_menu as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut c_void);
        let new_imp: Imp = std::mem::transmute(new_window as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject));
        objc2::ffi::class_addMethod(cls, sel!(applicationDockMenu:), menu_imp, c"@@:@".as_ptr());
        objc2::ffi::class_addMethod(cls, sel!(forgeNewWindow:), new_imp, c"v@:@".as_ptr());

        let menu: *mut AnyObject = msg_send![class!(NSMenu), new]; // kept for the life of the app
        let title: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c"New Window".as_ptr()];
        let key: *mut AnyObject = msg_send![class!(NSString), string];
        let item: *mut AnyObject = msg_send![menu, addItemWithTitle: title, action: sel!(forgeNewWindow:), keyEquivalent: key];
        let _: () = msg_send![item, setTarget: delegate];
        MENU.store(menu as *mut c_void, Ordering::SeqCst);
        // AppKit may have noted what the delegate responds to when it was set; set it again so the new methods count.
        let _: () = msg_send![ns_app, setDelegate: std::ptr::null_mut::<AnyObject>()];
        let _: () = msg_send![ns_app, setDelegate: delegate];
    }
}
