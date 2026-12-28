//! Delete to the Windows Recycle Bin, never permanently by surprise.

use std::path::Path;

/// Returned when the drive has no Recycle Bin (network share, USB stick, bin turned off).
pub const NO_RECYCLE_BIN: &str = "NO_RECYCLE_BIN";

#[cfg(target_os = "windows")]
pub fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use windows::core::{implement, Ref, Result as WinResult, HRESULT, HSTRING, PCWSTR};
    use windows::Win32::Foundation::E_ABORT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IBindCtx, CLSCTX_ALL,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
        IShellItem, SHCreateItemFromParsingName, FOFX_EARLYFAILURE, FOF_ALLOWUNDO, FOF_NO_UI,
        TSF_DELETE_RECYCLE_IF_POSSIBLE,
    };

    /// Windows says just before deleting whether the file will really go to the bin; stop it if not.
    #[implement(IFileOperationProgressSink)]
    struct RecycleOnly(Arc<AtomicBool>);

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
        fn PostDeleteItem(&self, _: u32, _: Ref<IShellItem>, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> WinResult<()> { Ok(()) }
        fn PostNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: &PCWSTR, _: u32, _: HRESULT, _: Ref<IShellItem>) -> WinResult<()> { Ok(()) }
        fn UpdateProgress(&self, _: u32, _: u32) -> WinResult<()> { Ok(()) }
        fn ResetTimer(&self) -> WinResult<()> { Ok(()) }
        fn PauseTimer(&self) -> WinResult<()> { Ok(()) }
        fn ResumeTimer(&self) -> WinResult<()> { Ok(()) }
    }

    // The shell does not accept the \\?\ prefix that canonicalize() adds
    let raw = path.to_string_lossy().replace('/', "\\"); // the shell API takes no forward slashes
    let plain = match raw.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string(),
    };

    let no_bin = Arc::new(AtomicBool::new(false));
    let run = || -> WinResult<()> {
        unsafe {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
            op.SetOperationFlags(FOF_NO_UI | FOF_ALLOWUNDO | FOFX_EARLYFAILURE)?;
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(plain.as_str()), None::<&IBindCtx>)?;
            let sink: IFileOperationProgressSink = RecycleOnly(no_bin.clone()).into();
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
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn move_to_recycle_bin(_: &Path) -> Result<(), String> {
    Err(NO_RECYCLE_BIN.into())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn missing_file_is_an_error() {
        assert!(move_to_recycle_bin(Path::new(r"C:\phazmo-no-such-file.mp3")).is_err());
    }

    /// Puts one tiny file into the real Recycle Bin, so it only runs on request.
    #[test]
    #[ignore]
    fn moves_a_file_to_the_bin() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("phazmo recycle test żółw.mp3");
        std::fs::write(&file, b"test").unwrap();
        move_to_recycle_bin(&file.canonicalize().unwrap()).unwrap();
        assert!(!file.exists());
    }
}
