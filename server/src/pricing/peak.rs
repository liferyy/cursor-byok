//! 判断 DeepSeek 的峰谷时段。
//!
//! 高峰时段为北京时间周一至周五 09:00–12:00、14:00–18:00（不含中国法定节假日）；
//! 其余时段，包括周末与法定节假日全天，按空闲时段计费。调休上班的周末按工作日处理。

use chrono::NaiveDate;

use super::holidays::PeakCalendar;

/// 空闲时段相对高峰单价的系数。
pub const OFF_PEAK_FACTOR: f64 = 0.5;

const PEAK_WINDOWS: [(u32, u32); 2] = [(9, 12), (14, 18)];

impl PeakCalendar {
    /// `date` 为北京时间日期（`YYYY-MM-DD`），`hour` 为北京时间整点小时。
    pub fn is_peak(&self, date: &str, hour: u32) -> bool {
        let in_window = PEAK_WINDOWS
            .iter()
            .any(|(start, end)| (*start..*end).contains(&hour));
        if !in_window || self.is_off_day(date) {
            return false;
        }
        is_weekday(date) || self.is_makeup_workday(date)
    }
}

fn is_weekday(date: &str) -> bool {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|value| chrono::Datelike::weekday(&value).number_from_monday() <= 5)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::super::holidays::PeakCalendar;

    fn calendar(off_days: &[&str], makeup_workdays: &[&str]) -> PeakCalendar {
        PeakCalendar::from_days_for_tests(off_days, makeup_workdays)
    }

    #[test]
    fn weekday_morning_and_afternoon_are_peak() {
        let calendar = calendar(&[], &[]);
        // 2026-11-10 是周二。
        assert!(calendar.is_peak("2026-11-10", 9));
        assert!(calendar.is_peak("2026-11-10", 11));
        assert!(calendar.is_peak("2026-11-10", 14));
        assert!(calendar.is_peak("2026-11-10", 17));
        assert!(!calendar.is_peak("2026-11-10", 12));
        assert!(!calendar.is_peak("2026-11-10", 8));
        assert!(!calendar.is_peak("2026-11-10", 18));
    }

    #[test]
    fn weekends_are_off_peak_unless_makeup_workdays() {
        let calendar = calendar(&[], &["2026-11-14"]);
        // 2026-11-14 是周六，2026-11-15 是周日。
        assert!(!calendar.is_peak("2026-11-15", 10));
        assert!(calendar.is_peak("2026-11-14", 10));
    }

    #[test]
    fn official_holidays_are_off_peak_all_day() {
        let calendar = calendar(&["2026-11-10"], &[]);
        assert!(!calendar.is_peak("2026-11-10", 9));
        assert!(!calendar.is_peak("2026-11-10", 15));
        assert!(calendar.is_peak("2026-11-11", 9));
    }

    #[test]
    fn invalid_dates_are_treated_as_off_peak() {
        assert!(!calendar(&[], &[]).is_peak("not-a-date", 10));
    }
}
