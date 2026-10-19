use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(15 * 60);
const MAX_ATTEMPTS: u32 = 20; // remember to update 
const MAX_ENTRIES: usize = 10_000;
const CLEANUP_INTERVAL: Duration = Duration::from_secs(60);

struct RateLimitEntry {
    window_start: Instant,
    attempts: u32,
}

struct RateLimiterState {
    entries: HashMap<String, RateLimitEntry>,
    last_cleanup: Instant,
}

pub struct RateLimiter {
    state: Mutex<RateLimiterState>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self {
            state: Mutex::new(RateLimiterState {
                entries: HashMap::new(),
                last_cleanup: Instant::now(),
            }),
        }
    }
}

impl RateLimiter {
    pub fn allow(&self, key: impl Into<String>) -> bool {
        self.allow_with_limit(key, MAX_ATTEMPTS)
    }

    pub fn allow_with_limit(&self, key: impl Into<String>, limit: u32) -> bool {
        if limit == 0 {
            return false;
        }
        let key = key.into();
        let now = Instant::now();

        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if now.duration_since(state.last_cleanup) >= CLEANUP_INTERVAL {
            state
                .entries
                .retain(|_, entry| now.duration_since(entry.window_start) < WINDOW);

            state.last_cleanup = now;
        }

        if let Some(entry) = state.entries.get_mut(&key) {
            if now.duration_since(entry.window_start) >= WINDOW {
                entry.window_start = now;
                entry.attempts = 1;
                return true;
            }

            if entry.attempts >= limit {
                return false;
            }

            entry.attempts += 1;
            return true;
        }

        if state.entries.len() >= MAX_ENTRIES {
            return false;
        }

        state.entries.insert(
            key,
            RateLimitEntry {
                window_start: now,
                attempts: 1,
            },
        );

        true
    }
}
