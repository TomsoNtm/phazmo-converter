//! Helper programs (FFmpeg, yt-dlp, Python) that end together with Phazmo, also when it crashes or is killed and
//! nothing can clean up. Windows does it: they are in a job that is closed with the last handle to it.
//!
//! Only what is started through here belongs to the job. The script that installs an update has to outlive Phazmo.

use std::process::{Output, Stdio};
use tokio::process::{Child, Command};

/// Makes the job. Without this call the first helper program makes it.
pub fn init() {
    #[cfg(windows)]
    windows_job::get();
}

/// `cmd.spawn()`, in the job.
pub fn spawn(cmd: &mut Command) -> std::io::Result<Child> {
    let child = cmd.spawn()?;
    #[cfg(windows)]
    windows_job::add(&child);
    Ok(child)
}

/// `cmd.output()`, in the job.
pub async fn output(cmd: &mut Command) -> std::io::Result<Output> {
    spawn(cmd.stdout(Stdio::piped()).stderr(Stdio::piped()))?.wait_with_output().await
}

#[cfg(windows)]
mod windows_job {
    use std::sync::OnceLock;
    use tokio::process::Child;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_TIMEOUT};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::WaitForSingleObject;

    pub struct Job(HANDLE);

    // SAFETY: a job handle may be used from every thread
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is ours and is not used any more
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    impl Job {
        pub fn new() -> windows::core::Result<Self> {
            // SAFETY: the structure lives through the call and its size is right. No program inherits the handle.
            unsafe {
                let job = Self(CreateJobObjectW(None, None)?);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let size = size_of_val(&limits) as u32;
                SetInformationJobObject(job.0, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size)?;
                Ok(job)
            }
        }

        pub fn add(&self, child: &Child) -> windows::core::Result<()> {
            let Some(process) = child.raw_handle().map(HANDLE) else { return Ok(()) };
            // SAFETY: `child` keeps its handle open during both calls
            unsafe {
                let added = AssignProcessToJobObject(self.0, process);
                // One that is already done cannot be added, and does not have to be
                if added.is_err() && WaitForSingleObject(process, 0) != WAIT_TIMEOUT {
                    return Ok(());
                }
                added
            }
        }
    }

    /// Never closed by us, so it lasts exactly as long as Phazmo. `None` when Windows does not give one.
    pub fn get() -> Option<&'static Job> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| Job::new().map_err(|e| log("job_create", &e)).ok()).as_ref()
    }

    /// Without the job the program works all the same; it only may stay behind after a crash.
    pub fn add(child: &Child) {
        if let Some(Err(e)) = get().map(|job| job.add(child)) {
            log("job_add", &e);
        }
    }

    fn log(step: &str, error: &windows::core::Error) {
        eprintln!("[Job] {step}: {error}");
        crate::trace::event(step, serde_json::json!({ "error": error.to_string() }));
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn a_program_ends_when_the_job_is_closed() {
        let job = windows_job::Job::new().unwrap();
        let ping = || {
            let mut cmd = Command::new(r"C:\Windows\System32\ping.exe");
            cmd.args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).creation_flags(0x08000000).kill_on_drop(true);
            cmd
        };
        let (mut inside, mut outside) = (ping().spawn().unwrap(), ping().spawn().unwrap());
        job.add(&inside).unwrap();
        assert!(inside.try_wait().unwrap().is_none());
        drop(job);
        tokio::time::timeout(Duration::from_secs(5), inside.wait()).await.expect("ended with the job").unwrap();
        assert!(outside.try_wait().unwrap().is_none(), "others go on");
        job_takes_no_finished_program().await;
    }

    async fn job_takes_no_finished_program() {
        let mut done = Command::new("cmd").args(["/c", "exit"]).creation_flags(0x08000000).spawn().unwrap();
        let handle_open = done.raw_handle().is_some();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(handle_open && windows_job::Job::new().unwrap().add(&done).is_ok());
        done.wait().await.unwrap();
    }

    #[tokio::test]
    async fn output_is_the_whole_output() {
        let out = output(Command::new("cmd").args(["/c", "echo a& echo b 1>&2& exit 3"]).creation_flags(0x08000000)).await.unwrap();
        assert_eq!((out.status.code(), out.stdout.as_slice(), out.stderr.as_slice()), (Some(3), b"a\r\n".as_slice(), b"b \r\n".as_slice()));
    }
}
