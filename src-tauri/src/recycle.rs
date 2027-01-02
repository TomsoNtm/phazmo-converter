//! Delete to the Windows Recycle Bin, never permanently by surprise.

use std::path::{Path, PathBuf};

/// Returned when the drive has no Recycle Bin (network share, USB stick, bin turned off).
pub const NO_RECYCLE_BIN: &str = "NO_RECYCLE_BIN";

/// The path without the `\\?\` that `canonicalize` adds and that the shell does not know.
pub(crate) fn plain_path(path: &str) -> String {
    let Some(rest) = path.strip_prefix(r"\\?\") else { return path.to_string() };
    match rest.split_at_checked(4) {
        Some((unc, share)) if unc.eq_ignore_ascii_case(r"UNC\") => format!(r"\\{share}"),
        _ => rest.to_string(),
    }
}

pub fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
    recycle(path).map(|_| ())
}

/// Move a file or a folder to the bin and tell where Windows keeps it there (`$Recycle.Bin\...\$R....mp3`).
#[cfg(target_os = "windows")]
pub fn recycle(path: &Path) -> Result<Option<PathBuf>, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use windows::core::{implement, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
    use windows::Win32::Foundation::E_ABORT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx, CLSCTX_ALL,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
        IShellItem, SHCreateItemFromParsingName, FOFX_EARLYFAILURE, FOF_ALLOWUNDO, FOF_NO_UI,
        SIGDN_FILESYSPATH, TSF_DELETE_RECYCLE_IF_POSSIBLE,
    };

    /// Windows says just before deleting whether the file will really go to the bin; stop it if not.
    #[implement(IFileOperationProgressSink)]
    struct RecycleOnly(Arc<AtomicBool>, Arc<Mutex<Option<PathBuf>>>);

    #[allow(non_snake_case)]
    impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> WinResult<()> {
            if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                self.0.store(true, Ordering::Relaxed);
                return Err(E_ABORT.into());
            }
            Ok(())
        }
        fn StartOperations(&self) -> WinResult<()> { Ok(()) }
        fn FinishOperations(&self, _: HRESULT) -> WinResult<()> { Ok(()) }
        fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> { Ok(()) }
        fn PostRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> { Ok(()) }
        fn PostMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> { Ok(()) }
        fn PostCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn PostDeleteItem(&self, _: u32, _: Ref<IShellItem>, _: HRESULT, in_bin: Ref<IShellItem>) -> WinResult<()> {
            if let Some(item) = in_bin.as_ref() {
                unsafe {
                    let name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
                    let path = name.to_string().ok().map(PathBuf::from);
                    CoTaskMemFree(Some(name.0 as *const _));
                    *self.1.lock().unwrap_or_else(|e| e.into_inner()) = path;
                }
            }
            Ok(())
        }
        fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> { Ok(()) }
        fn PostNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: &PCWSTR, _: u32, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn UpdateProgress(&self, _: u32, _: u32) -> WinResult<()> { Ok(()) }
        fn ResetTimer(&self) -> WinResult<()> { Ok(()) }
        fn PauseTimer(&self) -> WinResult<()> { Ok(()) }
        fn ResumeTimer(&self) -> WinResult<()> { Ok(()) }
    }

    // The shell does not accept the \\?\ prefix that canonicalize() adds
    let plain = plain_path(&path.to_string_lossy().replace('/', "\\")); // the shell API takes no forward slashes

    let no_bin = Arc::new(AtomicBool::new(false));
    let in_bin = Arc::new(Mutex::new(None));
    let run = || -> WinResult<()> {
        unsafe {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
            op.SetOperationFlags(FOF_NO_UI | FOF_ALLOWUNDO | FOFX_EARLYFAILURE)?;
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(plain.as_str()), None::<&IBindCtx>)?;
            let sink: IFileOperationProgressSink = RecycleOnly(no_bin.clone(), in_bin.clone()).into();
            op.DeleteItem(&item, &sink)?;
            op.PerformOperations()?;
            if op.GetAnyOperationsAborted()?.as_bool() {
                return Err(E_ABORT.into());
            }
            Ok(())
        }
    };
    let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let result = run();
    if com.is_ok() {
        unsafe { CoUninitialize() };
    }
    if no_bin.load(Ordering::Relaxed) {
        return Err(NO_RECYCLE_BIN.into());
    }
    result.map_err(|e| format!("Could not move to Recycle Bin: {}", e.message()))?;
    if path.exists() {
        return Err("Could not move to Recycle Bin: the file is in use.".into());
    }
    let place = in_bin.lock().unwrap_or_else(|e| e.into_inner()).take();
    Ok(place.filter(|p| p.exists()))
}

/// Take a file out of the bin. It lies there under another name on the same drive, so this is a
/// plain move; afterwards its `$I` note has to go, or the bin would list a file it no longer has.
pub fn restore(in_bin: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::rename(in_bin, target)?;
    if let Some(name) = in_bin.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix("$R")) {
        let _ = std::fs::remove_file(in_bin.with_file_name(format!("$I{name}")));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn recycle(_: &Path) -> Result<Option<PathBuf>, String> {
    Err(NO_RECYCLE_BIN.into())
}

#[test]
fn plain_paths_have_no_prefix() {
    for (path, plain) in [
        (r"\\?\C:\Music\a.mp3", r"C:\Music\a.mp3"),
        (r"\\?\UNC\nas\Music", r"\\nas\Music"),
        (r"\\?\unc\nas\Music", r"\\nas\Music"),
        (r"\\nas\Music", r"\\nas\Music"),
        (r"\\?\ż:", "ż:"),
    ] {
        assert_eq!(plain_path(path), plain);
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn missing_file_is_an_error() {
        assert!(move_to_recycle_bin(Path::new(r"C:\phazmo-no-such-file.mp3")).is_err());
    }

    /// Puts one tiny file into the real Recycle Bin and takes it back, so it only runs on request.
    #[test]
    #[ignore]
    fn moves_a_file_to_the_bin() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("phazmo recycle test żółw.mp3");
        std::fs::write(&file, b"test").unwrap();
        let in_bin = recycle(&file.canonicalize().unwrap()).unwrap().expect("path in the bin");
        assert!(!file.exists());
        restore(&in_bin, &file).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"test");
        assert!(!in_bin.exists());
    }
}
