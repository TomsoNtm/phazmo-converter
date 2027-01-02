//! How fast a download is, and which progress events the window gets.

use crate::models::DownloadProgressEvent;
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(3);
/// Bytes that wait in a buffer arrive within a millisecond, so a shorter time says nothing about the network.
const MIN_TIME: Duration = Duration::from_millis(500);

/// MB/s over the last seconds, counted from the bytes on this side. The speed that yt-dlp reports itself is not
/// usable: it divides the first buffered block by as little as 1 ms, which gives hundreds of MB/s.
#[derive(Debug, Default)]
pub struct SpeedMeter {
    samples: VecDeque<(Instant, u64)>,
}

impl SpeedMeter {
    /// `bytes`: everything downloaded so far. 0 until enough time has passed.
    pub fn update(&mut self, now: Instant, bytes: u64) -> f32 {
        // The download started again from the beginning
        if self.samples.back().is_some_and(|(_, before)| *before > bytes) {
            self.samples.clear();
        }
        self.samples.push_back((now, bytes));
        while self.samples.len() > 2 && now.duration_since(self.samples[1].0) >= WINDOW {
            self.samples.pop_front();
        }
        let (since, from) = self.samples[0];
        let time = now.duration_since(since);
        if time < MIN_TIME { 0.0 } else { ((bytes - from) as f64 / 1_048_576.0 / time.as_secs_f64()) as f32 }
    }
}

/// Lets through one event per job in 120 ms or 2 %. A new stage and the end of the transfer always pass: a track
/// that waits for FFmpeg would otherwise keep its last speed, and the window adds the speeds of all tracks.
#[derive(Default)]
pub struct ProgressThrottle {
    last: HashMap<String, (String, f32, bool, Instant)>,
}

impl ProgressThrottle {
    pub fn passes(&mut self, ev: &DownloadProgressEvent, now: Instant) -> bool {
        if matches!(ev.stage.as_str(), "done" | "error" | "cancelled") {
            self.last.remove(&ev.job_id);
            return true;
        }
        let is_moving = ev.speed_mbps > 0.0;
        let passes = self.last.get(&ev.job_id).is_none_or(|(stage, progress, was_moving, time)| {
            *stage != ev.stage
                || (*was_moving && !is_moving)
                || (ev.progress - progress).abs() >= 2.0
                || now.duration_since(*time) >= Duration::from_millis(120)
        });
        if passes {
            self.last.insert(ev.job_id.clone(), (ev.stage.clone(), ev.progress, is_moving, now));
        }
        passes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: u64 = 1_048_576;

    #[test]
    fn a_buffered_block_is_not_a_speed() {
        let (mut meter, start) = (SpeedMeter::default(), Instant::now());
        let at = |ms| start + Duration::from_millis(ms);
        // 1 MB after 2 ms would be 500 MB/s
        assert_eq!(meter.update(at(0), 0), 0.0);
        assert_eq!(meter.update(at(2), MB), 0.0);
        let speeds: Vec<f32> = (1..=20).map(|n| meter.update(at(n * 250), MB + n * MB)).collect();
        assert!(speeds.iter().all(|s| *s <= 6.1), "{speeds:?}");
        assert!((speeds[19] - 4.0).abs() < 0.1, "4 MB every second: {speeds:?}");

        assert_eq!(meter.update(at(5100), MB), 0.0, "started again");
        assert!((meter.update(at(6100), 3 * MB) - 2.0).abs() < 0.01);
        // Nothing comes any more
        assert!((0..20).map(|n| meter.update(at(6200 + n * 250), 3 * MB)).last().unwrap() < 0.01);
    }

    #[test]
    fn a_finished_transfer_always_takes_its_speed_back() {
        let (mut throttle, start) = (ProgressThrottle::default(), Instant::now());
        let event = |job: usize, stage: &str, progress, speed_mbps| DownloadProgressEvent {
            job_id: job.to_string(), track_id: 0, title: String::new(), artist: String::new(), stage: stage.into(),
            progress, speed_mbps, output_path: None, error: None, source: None,
        };
        // What the window adds up while 100 finished downloads wait for FFmpeg
        let mut shown = HashMap::new();
        for job in 0..100 {
            for ev in [event(job, "downloading", 79.6, 6.0), event(job, "downloading", 79.7, 5.0), event(job, "downloading", 80.0, 0.0)] {
                if throttle.passes(&ev, start) {
                    shown.insert(job, ev.speed_mbps);
                }
            }
        }
        assert_eq!(shown.values().sum::<f32>(), 0.0);

        assert!(!throttle.passes(&event(0, "downloading", 80.0, 0.0), start), "only once");
        assert!(throttle.passes(&event(0, "converting", 80.0, 0.0), start));
        assert!(throttle.passes(&event(0, "converting", 80.0, 0.0), start + Duration::from_millis(120)));
        assert!(throttle.passes(&event(0, "done", 100.0, 0.0), start));
    }
}
