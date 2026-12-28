//! CPU and memory of Phazmo and the tools it starts. Task Manager lists those separately.

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Older measurements would average over the time the panel was closed.
const MAX_GAP: Duration = Duration::from_secs(6);

#[derive(Debug, Clone, Serialize)]
pub struct UsagePart {
    pub name: &'static str,
    pub count: u32,
    /// Percent of the whole computer; None until there are two measurements.
    pub cpu: Option<f64>,
    pub memory: u64,
}

#[derive(Debug, Clone)]
struct Process {
    pid: u32,
    parent: u32,
    exe: String,
    /// Creation time; with the pid it names one process for good.
    created: u64,
    /// Processor time used so far, in 100 ns units.
    busy: u64,
    memory: u64,
}

struct Measurement {
    at: Instant,
    busy: HashMap<(u32, u64), u64>,
}

static LAST: Mutex<Option<Measurement>> = Mutex::new(None);

/// Name of a program that Phazmo starts for its own work.
fn part_name(exe: &str) -> Option<&'static str> {
    let exe = exe.to_ascii_lowercase();
    let stem = exe.strip_suffix(".exe").unwrap_or(&exe);
    match stem {
        "msedgewebview2" => Some("WebView"),
        "ffmpeg" | "ffprobe" => Some("ffmpeg"),
        "node" => Some("Node"),
        _ if stem.starts_with("yt-dlp") => Some("yt-dlp"),
        _ if stem.starts_with("python") => Some("Python"),
        _ => None,
    }
}

/// Phazmo and everything below it. Other programs it opened, like a music player, stay out.
fn own_processes(all: &[Process], root: u32) -> Vec<(&'static str, &Process)> {
    let Some(app) = all.iter().find(|p| p.pid == root) else { return Vec::new() };
    let mut found = vec![("Phazmo", app)];
    let mut next = 0;
    while let Some(&(name, parent)) = found.get(next) {
        next += 1;
        for child in all {
            // Windows reuses process ids: a child cannot be older than its parent
            if child.parent != parent.pid || child.pid == parent.pid || child.created < parent.created {
                continue;
            }
            let name = if child.exe.eq_ignore_ascii_case("conhost.exe") { Some(name) } else { part_name(&child.exe) };
            if let Some(name) = name {
                found.push((name, child));
            }
        }
    }
    found
}

fn summarize(own: &[(&'static str, &Process)], last: Option<(&Measurement, Duration)>, cores: usize) -> Vec<UsagePart> {
    let mut parts: BTreeMap<&'static str, (UsagePart, u64)> = BTreeMap::new();
    for (name, p) in own {
        let (part, busy) = parts
            .entry(name)
            .or_insert_with(|| (UsagePart { name, count: 0, cpu: None, memory: 0 }, 0));
        if !p.exe.eq_ignore_ascii_case("conhost.exe") {
            part.count += 1;
        }
        part.memory += p.memory;
        // A process that is not in the last measurement started after it
        let before = last.and_then(|(m, _)| m.busy.get(&(p.pid, p.created))).copied().unwrap_or(0);
        *busy += p.busy.saturating_sub(before);
    }
    let mut parts: Vec<UsagePart> = parts
        .into_values()
        .map(|(mut part, busy)| {
            part.cpu = last.map(|(_, gap)| {
                let available = gap.as_secs_f64() * 1e7 * cores.max(1) as f64;
                (busy as f64 / available * 100.0).min(100.0)
            });
            part
        })
        .collect();
    parts.sort_by_key(|p| (p.name != "Phazmo", p.name != "WebView"));
    parts
}

#[cfg(windows)]
fn all_processes() -> Vec<Process> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut all = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return all };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
            let pid = entry.th32ProcessID;
            // Only the programs that can be ours are opened
            if pid == std::process::id() || part_name(&exe).is_some() || exe.eq_ignore_ascii_case("conhost.exe") {
                if let Some((created, busy, memory)) = measure(pid) {
                    all.push(Process { pid, parent: entry.th32ParentProcessID, exe, created, busy, memory });
                }
            }
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    all
}

/// Creation time, processor time and memory of one process.
#[cfg(windows)]
unsafe fn measure(pid: u32) -> Option<(u64, u64, u64)> {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2,
    };
    use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let ticks = |t: FILETIME| (t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64;
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let (mut created, mut exited, mut kernel, mut user) = Default::default();
    let times = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user);
    // The private working set is what Task Manager shows; older Windows 10 does not report it
    let mut full = PROCESS_MEMORY_COUNTERS_EX2::default();
    let size = std::mem::size_of_val(&full) as u32;
    let memory = if GetProcessMemoryInfo(process, (&raw mut full).cast(), size).is_ok() {
        full.PrivateWorkingSetSize
    } else {
        let mut basic = PROCESS_MEMORY_COUNTERS::default();
        let size = std::mem::size_of_val(&basic) as u32;
        let _ = GetProcessMemoryInfo(process, &mut basic, size);
        basic.WorkingSetSize
    };
    let _ = CloseHandle(process);
    times.ok()?;
    Some((ticks(created), ticks(kernel) + ticks(user), memory as u64))
}

#[cfg(not(windows))]
fn all_processes() -> Vec<Process> {
    Vec::new()
}

fn take_measurement() -> Vec<UsagePart> {
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let all = all_processes();
    let at = Instant::now();
    let own = own_processes(&all, std::process::id());
    let recent = last.as_ref().map(|m| (m, at - m.at)).filter(|(_, gap)| *gap <= MAX_GAP && !gap.is_zero());
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let parts = summarize(&own, recent, cores);
    *last = Some(Measurement { at, busy: own.iter().map(|(_, p)| ((p.pid, p.created), p.busy)).collect() });
    parts
}

/// The queue panel asks for this only while it is open. Empty while the window is out of sight.
#[tauri::command]
pub async fn resource_usage(window: tauri::WebviewWindow) -> Result<Vec<UsagePart>, String> {
    if !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(take_measurement).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, parent: u32, exe: &str, created: u64, busy: u64) -> Process {
        Process { pid, parent, exe: exe.into(), created, busy, memory: 10 }
    }

    #[test]
    fn test_only_own_tools_are_counted() {
        let all = [
            process(1, 0, "Phazmo.exe", 100, 0),
            process(2, 1, "ffmpeg.exe", 110, 0),
            process(3, 2, "conhost.exe", 111, 0),
            process(4, 1, "yt-dlp.exe", 120, 0),
            process(5, 4, "yt-dlp.exe", 121, 0),
            process(6, 1, "vlc.exe", 130, 0),
            process(7, 9, "ffmpeg.exe", 130, 0),
            // Its real parent is gone and Phazmo got the same process id later
            process(8, 1, "python.exe", 50, 0),
        ];
        let parts = summarize(&own_processes(&all, 1), None, 4);
        let seen: Vec<_> = parts.iter().map(|p| (p.name, p.count, p.memory)).collect();
        assert_eq!(seen, [("Phazmo", 1, 10), ("ffmpeg", 1, 20), ("yt-dlp", 2, 20)]);
        assert!(parts.iter().all(|p| p.cpu.is_none()));
    }

    #[test]
    fn test_cpu_is_a_share_of_all_cores() {
        let last = Measurement { at: Instant::now(), busy: HashMap::from([((1, 100), 5_000_000)]) };
        let all = [process(1, 0, "Phazmo.exe", 100, 15_000_000), process(2, 1, "ffmpeg.exe", 110, 20_000_000)];
        let parts = summarize(&own_processes(&all, 1), Some((&last, Duration::from_secs(2))), 4);
        // 1 s and 2 s of work in 2 s on 4 cores
        assert_eq!(parts[0].cpu, Some(12.5));
        assert_eq!(parts[1].cpu, Some(25.0));
    }

    #[cfg(windows)]
    #[test]
    fn test_this_process_can_be_measured() {
        let all = all_processes();
        let own = own_processes(&all, std::process::id());
        assert!(own[0].1.created > 0 && own[0].1.memory > 0);
    }
}
