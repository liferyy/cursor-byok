//! 计算模型用量的费用估算。
//!
//! 单价统一为人民币 / 百万 Token。DeepSeek 采用峰谷计价：配置的是高峰单价，
//! 空闲时段按 50% 计费；峰谷由 [`PeakCalendar`] 按北京时间判断。

mod holidays;
mod peak;

pub use holidays::PeakCalendar;
pub use peak::OFF_PEAK_FACTOR;

use crate::model::{ModelPricing, PricingMode, PricingRates};

/// 一段用量中的四类 Token 数量。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenCounts {
    pub input: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub output: i64,
}

impl TokenCounts {
    pub fn total(self) -> i64 {
        self.input
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_write)
            .saturating_add(self.output)
    }

    pub fn add(&mut self, other: Self) {
        self.input = self.input.saturating_add(other.input);
        self.cache_read = self.cache_read.saturating_add(other.cache_read);
        self.cache_write = self.cache_write.saturating_add(other.cache_write);
        self.output = self.output.saturating_add(other.output);
    }
}

/// 按四类 Token 拆分的费用，单位人民币。
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cost {
    pub input: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub output: f64,
}

impl Cost {
    pub fn total(self) -> f64 {
        self.input + self.cache_read + self.cache_write + self.output
    }

    pub fn add(&mut self, other: Self) {
        self.input += other.input;
        self.cache_read += other.cache_read;
        self.cache_write += other.cache_write;
        self.output += other.output;
    }
}

/// 估算一段用量在给定定价下的费用；未定价返回 `None`。
pub fn estimate(pricing: &ModelPricing, usage: TokenCounts, off_peak: bool) -> Option<Cost> {
    let rates = pricing.rates()?;
    let factor = if pricing.mode == PricingMode::DeepSeek && off_peak {
        OFF_PEAK_FACTOR
    } else {
        1.0
    };
    Some(cost_at(rates, usage, factor))
}

fn cost_at(rates: PricingRates, usage: TokenCounts, factor: f64) -> Cost {
    let tokens = |count: i64, price: f64| count.max(0) as f64 * price * factor / 1_000_000.0;
    Cost {
        input: tokens(usage.input, rates.input_per_million),
        cache_read: tokens(usage.cache_read, rates.cache_read_per_million),
        cache_write: tokens(usage.cache_write, rates.cache_write_per_million),
        output: tokens(usage.output, rates.output_per_million),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deepseek_pricing() -> ModelPricing {
        ModelPricing {
            mode: PricingMode::DeepSeek,
            input_per_million: Some(2.0),
            output_per_million: Some(8.0),
            cache_read_per_million: Some(0.04),
            cache_write_per_million: Some(0.0),
        }
    }

    #[test]
    fn unpriced_models_produce_no_cost() {
        assert_eq!(
            estimate(&ModelPricing::default(), TokenCounts::default(), false),
            None
        );
    }

    #[test]
    fn deepseek_pricing_halves_the_price_off_peak() {
        let usage = TokenCounts {
            input: 1_000_000,
            cache_read: 1_000_000,
            output: 1_000_000,
            ..Default::default()
        };
        let peak = estimate(&deepseek_pricing(), usage, false).unwrap();
        assert!((peak.total() - 10.04).abs() < 1e-9);
        assert!((peak.input - 2.0).abs() < 1e-9);
        assert!((peak.cache_read - 0.04).abs() < 1e-9);

        let off_peak = estimate(&deepseek_pricing(), usage, true).unwrap();
        assert!((off_peak.total() - 5.02).abs() < 1e-9);
    }

    #[test]
    fn fixed_pricing_ignores_the_peak_split() {
        let pricing = ModelPricing {
            mode: PricingMode::Fixed,
            input_per_million: Some(3.0),
            output_per_million: Some(6.0),
            cache_read_per_million: Some(0.3),
            cache_write_per_million: Some(3.0),
        };
        let usage = TokenCounts {
            input: 1_000_000,
            output: 1_000_000,
            ..Default::default()
        };
        let peak = estimate(&pricing, usage, false).unwrap();
        let off_peak = estimate(&pricing, usage, true).unwrap();
        assert_eq!(peak, off_peak);
        assert!((peak.total() - 9.0).abs() < 1e-9);
    }
}
