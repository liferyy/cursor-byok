//! 中国法定节假日与调休数据（来源：holiday-cn 开放数据）。
//!
//! 数据按年下载并缓存到本机数据目录，启动时若缺少当前年份则补刷；
//! 无法联网时沿用缓存，没有缓存时只按周一至周五判断高峰。

use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
    time::Duration,
};

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};

use crate::config;

const SOURCES: [&str; 2] = [
    "https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/",
    "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/",
];
const CACHE_FILE_NAME: &str = "holidays-cn.json";
const FETCH_TIMEOUT: Duration = Duration::from_secs(8);
const BEIJING_OFFSET_HOURS: i64 = 8;

/// 判断 DeepSeek 峰谷时段所需的日历；可在多个任务间共享。
#[derive(Clone, Default)]
pub struct PeakCalendar {
    days: Arc<RwLock<CalendarDays>>,
}

#[derive(Default)]
struct CalendarDays {
    /// 日期（北京时间 `YYYY-MM-DD`）→ 是否休假。
    days: HashMap<String, bool>,
    years: HashSet<i32>,
}

#[derive(Default, Deserialize, Serialize)]
struct CacheFile {
    #[serde(default)]
    days: Vec<HolidayDay>,
}

#[derive(Clone, Deserialize, Serialize)]
struct HolidayDay {
    date: String,
    #[serde(rename = "isOffDay", default)]
    is_off_day: bool,
}

#[derive(Deserialize)]
struct YearFile {
    #[serde(default)]
    days: Vec<HolidayDay>,
}

impl PeakCalendar {
    /// 读取本机缓存；缺失时只按周末判断，等待 [`Self::refresh_if_needed`] 补刷。
    pub fn managed() -> Self {
        let calendar = Self::default();
        if let Ok(directory) = config::managed_data_dir() {
            calendar.load_cache(&directory.join("cache").join(CACHE_FILE_NAME));
        }
        calendar
    }

    pub fn is_off_day(&self, date: &str) -> bool {
        self.days.read().days.get(date) == Some(&true)
    }

    pub fn is_makeup_workday(&self, date: &str) -> bool {
        self.days.read().days.get(date) == Some(&false)
    }

    /// 当前年份缺少数据时下载当年与次年安排；失败时沿用已有缓存。
    pub async fn refresh_if_needed(&self, client: &reqwest::Client) {
        let year = beijing_year();
        if self.days.read().years.contains(&year) {
            return;
        }
        let mut fetched = Vec::new();
        for target in [year, year + 1] {
            match fetch_year(client, target).await {
                Ok(days) => fetched.push((target, days)),
                Err(error) => {
                    tracing::warn!(%error, year = target, "failed to fetch Chinese holiday data")
                }
            }
        }
        if fetched.is_empty() {
            tracing::warn!("Chinese holiday data unavailable; peak hours fall back to weekdays");
            return;
        }
        let snapshot = {
            let mut days = self.days.write();
            for (_, items) in &fetched {
                days.apply(items);
            }
            days.snapshot()
        };
        if let Ok(directory) = config::managed_data_dir() {
            let path = directory.join("cache").join(CACHE_FILE_NAME);
            if let Err(error) = write_cache(&path, &snapshot).await {
                tracing::warn!(%error, path = %path.display(), "failed to cache Chinese holiday data");
            }
        }
        tracing::info!(years = ?fetched.iter().map(|(year, _)| *year).collect::<Vec<_>>(), "Chinese holiday data refreshed");
    }

    fn load_cache(&self, path: &Path) {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return;
        };
        match serde_json::from_str::<CacheFile>(&raw) {
            Ok(cache) => {
                let mut days = self.days.write();
                days.apply(&cache.days);
            }
            Err(error) => {
                tracing::warn!(%error, path = %path.display(), "failed to read Chinese holiday cache")
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn from_days_for_tests(off_days: &[&str], makeup_workdays: &[&str]) -> Self {
        let calendar = Self::default();
        let mut days = calendar.days.write();
        for date in off_days {
            days.days.insert((*date).into(), true);
        }
        for date in makeup_workdays {
            days.days.insert((*date).into(), false);
        }
        drop(days);
        calendar
    }
}

impl CalendarDays {
    fn apply(&mut self, items: &[HolidayDay]) {
        for item in items {
            if !is_iso_date(&item.date) {
                continue;
            }
            self.days.insert(item.date.clone(), item.is_off_day);
            if let Ok(year) = item.date[..4].parse() {
                self.years.insert(year);
            }
        }
    }

    fn snapshot(&self) -> CacheFile {
        let mut days = self
            .days
            .iter()
            .map(|(date, is_off_day)| HolidayDay {
                date: date.clone(),
                is_off_day: *is_off_day,
            })
            .collect::<Vec<_>>();
        days.sort_by(|left, right| left.date.cmp(&right.date));
        CacheFile { days }
    }
}

async fn fetch_year(client: &reqwest::Client, year: i32) -> Result<Vec<HolidayDay>, String> {
    let mut last_error = String::from("no holiday data source configured");
    for base in SOURCES {
        let url = format!("{base}{year}.json");
        match fetch_json(client, &url).await {
            Ok(file) => {
                let days = file
                    .days
                    .into_iter()
                    .filter(|day| {
                        day.date.starts_with(&format!("{year}-")) && is_iso_date(&day.date)
                    })
                    .collect::<Vec<_>>();
                if !days.is_empty() {
                    return Ok(days);
                }
                last_error = format!("{url} returned no days for {year}");
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Result<YearFile, String> {
    let response = client
        .get(url)
        .timeout(FETCH_TIMEOUT)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response.json().await.map_err(|error| error.to_string())
}

async fn write_cache(path: &Path, cache: &CacheFile) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let body = serde_json::to_vec(cache)?;
    tokio::fs::write(path, body).await
}

fn is_iso_date(value: &str) -> bool {
    value.len() == 10
        && value
            .as_bytes()
            .iter()
            .enumerate()
            .all(|(index, byte)| match index {
                4 | 7 => *byte == b'-',
                _ => byte.is_ascii_digit(),
            })
}

fn beijing_year() -> i32 {
    let beijing = chrono::Utc::now() + chrono::Duration::hours(BEIJING_OFFSET_HOURS);
    chrono::Datelike::year(&beijing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cached_days_split_holidays_and_makeup_workdays() {
        let calendar = PeakCalendar::from_days_for_tests(&["2026-10-01"], &["2026-10-10"]);
        assert!(calendar.is_off_day("2026-10-01"));
        assert!(!calendar.is_makeup_workday("2026-10-01"));
        assert!(calendar.is_makeup_workday("2026-10-10"));
        assert!(!calendar.is_off_day("2026-10-02"));
    }

    #[test]
    fn applying_days_replaces_and_tracks_years() {
        let mut days = CalendarDays::default();
        days.apply(&[
            HolidayDay {
                date: "2026-05-01".into(),
                is_off_day: true,
            },
            HolidayDay {
                date: "2026-05-09".into(),
                is_off_day: false,
            },
            HolidayDay {
                date: "not-a-date".into(),
                is_off_day: true,
            },
        ]);
        assert!(days.years.contains(&2026));
        assert_eq!(days.days.len(), 2);
        assert_eq!(days.snapshot().days.len(), 2);
    }

    #[test]
    fn only_iso_dates_are_accepted() {
        assert!(is_iso_date("2026-01-01"));
        assert!(!is_iso_date("2026-1-01"));
        assert!(!is_iso_date("2026/01/01"));
        assert!(!is_iso_date(""));
    }
}
