//! Provides aggregate data for the control API.
//! Efficient database aggregates for the desktop overview.

use std::collections::BTreeMap;

use chrono::Utc;
use sqlx::Row;

use crate::{
    model::{
        ModelPricing, Overview, OverviewCost, OverviewMetrics, OverviewModelCost, TokenUsageBucket,
        TokenUsageGranularity,
    },
    pricing::{self, PeakCalendar, TokenCounts},
    Result,
};

use super::Store;

const OVERVIEW_DAYS: u64 = 365;
const MAX_RANGE_BUCKETS: i64 = 60;
const MAX_EXPLICIT_BUCKETS: i64 = 1440;
const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
const DAY_MS: i64 = 24 * HOUR_MS;

impl Store {
    pub async fn overview(
        &self,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        model_hashes: Option<&str>,
        bucket_ms: Option<i64>,
        calendar: &PeakCalendar,
    ) -> Result<Overview> {
        let call_row = sqlx::query(
            "SELECT
                COUNT(*) AS llm_calls,
                COALESCE(SUM(status = 'completed'), 0) AS successful_calls,
                COALESCE(SUM(status != 'completed'), 0) AS failed_calls
             FROM llm_calls
             WHERE status != 'running'
               AND (? IS NULL OR created_at_ms >= ?)
               AND (? IS NULL OR created_at_ms < ?)
               AND (? IS NULL OR model_hash IN (SELECT value FROM json_each(?)))",
        )
        .bind(start_ms)
        .bind(start_ms)
        .bind(end_ms)
        .bind(end_ms)
        .bind(model_hashes)
        .bind(model_hashes)
        .fetch_one(&self.pool)
        .await?;
        let token_row = sqlx::query(&format!(
            "SELECT
                COALESCE(SUM({fresh_input}), 0) AS input_tokens,
                COALESCE(SUM(COALESCE(cache_read_tokens, 0)), 0) AS cache_read_tokens,
                COALESCE(SUM(COALESCE(cache_write_tokens, 0)), 0) AS cache_write_tokens,
                COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS output_tokens
             FROM llm_calls
             WHERE (? IS NULL OR created_at_ms >= ?)
               AND (? IS NULL OR created_at_ms < ?)
               AND (? IS NULL OR model_hash IN (SELECT value FROM json_each(?)))",
            fresh_input = fresh_input_sql(),
        ))
        .bind(start_ms)
        .bind(start_ms)
        .bind(end_ms)
        .bind(end_ms)
        .bind(model_hashes)
        .bind(model_hashes)
        .fetch_one(&self.pool)
        .await?;

        let input_tokens = non_negative(token_row.try_get("input_tokens")?);
        let cache_read_tokens = non_negative(token_row.try_get("cache_read_tokens")?);
        let cache_write_tokens = non_negative(token_row.try_get("cache_write_tokens")?);
        let output_tokens = non_negative(token_row.try_get("output_tokens")?);
        let prompt_tokens = saturating_sum(&[input_tokens, cache_read_tokens, cache_write_tokens]);
        let metrics = OverviewMetrics {
            llm_calls: call_row.try_get("llm_calls")?,
            successful_calls: call_row.try_get("successful_calls")?,
            failed_calls: call_row.try_get("failed_calls")?,
            token_usage: prompt_tokens.saturating_add(output_tokens),
            prompt_tokens,
            input_tokens,
            cache_read_tokens,
            cache_write_tokens,
            output_tokens,
        };

        let (token_usage_granularity, bucket_ms, series_start_ms, bucket_count) =
            token_usage_buckets(start_ms, end_ms, bucket_ms);
        let rows = sqlx::query(&format!(
            "SELECT
                (created_at_ms / {bucket_ms}) * {bucket_ms} AS bucket_start_ms,
                COALESCE(SUM({fresh_input}), 0) AS input_tokens,
                COALESCE(SUM(COALESCE(cache_read_tokens, 0)), 0) AS cache_read_tokens,
                COALESCE(SUM(COALESCE(cache_write_tokens, 0)), 0) AS cache_write_tokens,
                COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS output_tokens
             FROM llm_calls
             WHERE created_at_ms >= ?
               AND (? IS NULL OR created_at_ms < ?)
               AND (? IS NULL OR model_hash IN (SELECT value FROM json_each(?)))
             GROUP BY bucket_start_ms
             ORDER BY bucket_start_ms",
            fresh_input = fresh_input_sql(),
        ))
        .bind(start_ms.unwrap_or(series_start_ms).max(series_start_ms))
        .bind(end_ms)
        .bind(end_ms)
        .bind(model_hashes)
        .bind(model_hashes)
        .fetch_all(&self.pool)
        .await?;
        let mut recorded = rows
            .into_iter()
            .map(|row| {
                let bucket_start_ms: i64 = row.try_get("bucket_start_ms")?;
                Ok((
                    bucket_start_ms,
                    TokenUsageBucket {
                        bucket_start_ms,
                        input_tokens: non_negative(row.try_get("input_tokens")?),
                        cache_read_tokens: non_negative(row.try_get("cache_read_tokens")?),
                        cache_write_tokens: non_negative(row.try_get("cache_write_tokens")?),
                        output_tokens: non_negative(row.try_get("output_tokens")?),
                    },
                ))
            })
            .collect::<Result<BTreeMap<_, _>>>()?;
        let token_usage_series = (0..bucket_count)
            .map(|offset| series_start_ms.saturating_add(offset.saturating_mul(bucket_ms)))
            .map(|bucket_start_ms| {
                recorded
                    .remove(&bucket_start_ms)
                    .unwrap_or(TokenUsageBucket {
                        bucket_start_ms,
                        ..TokenUsageBucket::default()
                    })
            })
            .collect();

        let cost = self
            .overview_cost(start_ms, end_ms, model_hashes, calendar)
            .await?;

        Ok(Overview {
            metrics,
            token_usage_granularity,
            token_usage_series,
            cost,
        })
    }

    /// 按模型与北京时间的“日期 + 整点”聚合用量，再按各自定价估算人民币费用。
    async fn overview_cost(
        &self,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        model_hashes: Option<&str>,
        calendar: &PeakCalendar,
    ) -> Result<OverviewCost> {
        let rows = sqlx::query(&format!(
            "SELECT
                model_hash,
                MAX(display_name) AS display_name,
                date(created_at_ms / 1000, 'unixepoch', '+8 hours') AS beijing_date,
                CAST(strftime('%H', created_at_ms / 1000, 'unixepoch', '+8 hours') AS INTEGER) AS beijing_hour,
                COALESCE(SUM({fresh_input}), 0) AS input_tokens,
                COALESCE(SUM(COALESCE(cache_read_tokens, 0)), 0) AS cache_read_tokens,
                COALESCE(SUM(COALESCE(cache_write_tokens, 0)), 0) AS cache_write_tokens,
                COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS output_tokens
             FROM llm_calls
             WHERE (? IS NULL OR created_at_ms >= ?)
               AND (? IS NULL OR created_at_ms < ?)
               AND (? IS NULL OR model_hash IN (SELECT value FROM json_each(?)))
             GROUP BY model_hash, beijing_date, beijing_hour",
            fresh_input = fresh_input_sql(),
        ))
        .bind(start_ms)
        .bind(start_ms)
        .bind(end_ms)
        .bind(end_ms)
        .bind(model_hashes)
        .bind(model_hashes)
        .fetch_all(&self.pool)
        .await?;

        let pricing = self.model_pricing().await?;
        let mut models = BTreeMap::<Option<String>, ModelCostAccumulator>::new();
        for row in rows {
            let model_hash: Option<String> = row.try_get("model_hash")?;
            let display_name: Option<String> = row.try_get("display_name")?;
            let beijing_date: String = row.try_get("beijing_date")?;
            let beijing_hour: i64 = row.try_get("beijing_hour")?;
            let entry = models
                .entry(model_hash)
                .or_insert_with(|| ModelCostAccumulator {
                    display_name: display_name.unwrap_or_default(),
                    ..ModelCostAccumulator::default()
                });
            let usage = TokenCounts {
                input: non_negative(row.try_get("input_tokens")?),
                cache_read: non_negative(row.try_get("cache_read_tokens")?),
                cache_write: non_negative(row.try_get("cache_write_tokens")?),
                output: non_negative(row.try_get("output_tokens")?),
            };
            if calendar.is_peak(&beijing_date, u32::try_from(beijing_hour).unwrap_or(0)) {
                entry.peak.add(usage);
            } else {
                entry.off_peak.add(usage);
            }
        }

        let mut cost = OverviewCost::default();
        for (model_hash, accumulator) in models {
            let model_pricing: ModelPricing = model_hash
                .as_deref()
                .and_then(|hash| pricing.get(hash))
                .copied()
                .unwrap_or_default();
            let priced = model_pricing.is_priced();
            let mut model_cost = pricing::Cost::default();
            if priced {
                for (usage, off_peak) in [(accumulator.peak, false), (accumulator.off_peak, true)] {
                    if let Some(part) = pricing::estimate(&model_pricing, usage, off_peak) {
                        model_cost.add(part);
                    }
                }
            }
            let tokens = accumulator.total();
            if !priced {
                cost.unpriced_tokens = cost.unpriced_tokens.saturating_add(tokens.total());
            }
            cost.cache_read += model_cost.cache_read;
            cost.cache_write += model_cost.cache_write;
            cost.models.push(OverviewModelCost {
                model_hash,
                display_name: accumulator.display_name,
                priced,
                cost: model_cost.total(),
                input_tokens: tokens.input,
                cache_read_tokens: tokens.cache_read,
                cache_write_tokens: tokens.cache_write,
                output_tokens: tokens.output,
            });
        }
        cost.models.sort_by(|left, right| {
            right
                .cost
                .total_cmp(&left.cost)
                .then_with(|| left.display_name.cmp(&right.display_name))
        });
        cost.total = cost.models.iter().map(|model| model.cost).sum();
        Ok(cost)
    }
}

#[derive(Debug, Default)]
struct ModelCostAccumulator {
    display_name: String,
    peak: TokenCounts,
    off_peak: TokenCounts,
}

impl ModelCostAccumulator {
    fn total(&self) -> TokenCounts {
        TokenCounts {
            input: self.peak.input.saturating_add(self.off_peak.input),
            cache_read: self
                .peak
                .cache_read
                .saturating_add(self.off_peak.cache_read),
            cache_write: self
                .peak
                .cache_write
                .saturating_add(self.off_peak.cache_write),
            output: self.peak.output.saturating_add(self.off_peak.output),
        }
    }
}

fn token_usage_buckets(
    start_ms: Option<i64>,
    end_ms: Option<i64>,
    requested_bucket_ms: Option<i64>,
) -> (TokenUsageGranularity, i64, i64, i64) {
    if let (Some(start_ms), Some(end_ms)) = (start_ms, end_ms) {
        let duration_ms = end_ms.saturating_sub(start_ms).max(1);
        let explicit_bucket_ms = requested_bucket_ms.filter(|bucket_ms| *bucket_ms >= MINUTE_MS);
        let bucket_ms = explicit_bucket_ms.unwrap_or({
            if duration_ms <= HOUR_MS {
                MINUTE_MS
            } else if duration_ms <= MAX_RANGE_BUCKETS * HOUR_MS {
                HOUR_MS
            } else {
                DAY_MS
            }
        });
        let granularity = if bucket_ms < HOUR_MS {
            TokenUsageGranularity::Minute
        } else if bucket_ms < DAY_MS {
            TokenUsageGranularity::Hour
        } else {
            TokenUsageGranularity::Day
        };
        let max_buckets = if explicit_bucket_ms.is_some() {
            MAX_EXPLICIT_BUCKETS
        } else {
            MAX_RANGE_BUCKETS
        };
        let last_bucket_ms = end_ms.saturating_sub(1).div_euclid(bucket_ms) * bucket_ms;
        let first_bucket_ms = start_ms.div_euclid(bucket_ms) * bucket_ms;
        let bucket_count =
            ((last_bucket_ms - first_bucket_ms).div_euclid(bucket_ms) + 1).clamp(1, max_buckets);
        let series_start_ms =
            last_bucket_ms.saturating_sub((bucket_count - 1).saturating_mul(bucket_ms));
        return (granularity, bucket_ms, series_start_ms, bucket_count);
    }

    let today_start_ms = Utc::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|value| value.and_utc().timestamp_millis())
        .unwrap_or(0);
    let series_start_ms = today_start_ms.saturating_sub(
        i64::try_from(OVERVIEW_DAYS - 1)
            .unwrap_or(0)
            .saturating_mul(DAY_MS),
    );
    (
        TokenUsageGranularity::Day,
        DAY_MS,
        series_start_ms,
        i64::try_from(OVERVIEW_DAYS).unwrap_or(0),
    )
}

fn fresh_input_sql() -> &'static str {
    "CASE
        WHEN request_type = 'anthropic' THEN MAX(0, COALESCE(input_tokens, 0))
        ELSE MAX(0, COALESCE(input_tokens, 0)
            - COALESCE(cache_read_tokens, 0)
            - COALESCE(cache_write_tokens, 0))
     END"
}

fn non_negative(value: i64) -> i64 {
    value.max(0)
}

fn saturating_sum(values: &[i64]) -> i64 {
    values
        .iter()
        .fold(0_i64, |total, value| total.saturating_add(*value))
}

#[cfg(test)]
mod tests {
    use chrono::{TimeZone, Utc};

    use super::*;
    use crate::model::{ModelConfigInput, ModelType, PricingMode, OPENAI_CHAT_ENDPOINT};
    use crate::pricing::PeakCalendar;

    fn model_input(model_id: &str, pricing: ModelPricing) -> ModelConfigInput {
        ModelConfigInput {
            sort_order: 0,
            display_name: model_id.into(),
            group_name: None,
            model_type: ModelType::OpenAi,
            base_url: "https://example.com".into(),
            use_full_url: false,
            api_key: "test-key".into(),
            tooltip_data: model_id.into(),
            model_id: model_id.into(),
            pricing,
            reasoning_effort: None,
            openai_endpoint: OPENAI_CHAT_ENDPOINT.into(),
            openai_extra_params_enabled: false,
            openai_extra_params: serde_json::json!({}),
            custom_headers_enabled: false,
            custom_headers: serde_json::json!({}),
            anthropic_extra_params_enabled: false,
            anthropic_extra_params: serde_json::json!({}),
            context_window_tokens: None,
            max_completion_tokens: None,
            anthropic_max_tokens: None,
            anthropic_thinking_effort: None,
            thinking_budget_tokens: None,
        }
    }

    fn beijing_ms(day: u32, hour: u32) -> i64 {
        Utc.with_ymd_and_hms(2026, 11, day, hour, 0, 0)
            .unwrap()
            .timestamp_millis()
    }

    #[allow(clippy::too_many_arguments)]
    async fn insert_call(
        store: &Store,
        call_id: &str,
        model_hash: &str,
        created_at_ms: i64,
        input_tokens: i64,
        cache_read_tokens: i64,
        cache_write_tokens: i64,
        output_tokens: i64,
    ) {
        sqlx::query(
            r#"INSERT INTO llm_calls(
                call_id, run_id, conversation_id, provider_call_index, model_hash, provider_type,
                provider_url, request_type, request_url, model_id, display_name, status,
                created_at_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                message_count, tool_count, detailed
            ) VALUES (?, 'run', 'conversation', 0, ?, 'openai-chat', 'https://example.com',
                'openai-chat', 'https://example.com/v1/chat/completions', 'test-model',
                'Test Model', 'completed', ?, ?, ?, ?, ?, 0, 0, 0)"#,
        )
        .bind(call_id)
        .bind(model_hash)
        .bind(created_at_ms)
        .bind(input_tokens)
        .bind(output_tokens)
        .bind(cache_read_tokens)
        .bind(cache_write_tokens)
        .execute(&store.pool)
        .await
        .unwrap();
    }

    /// 峰谷按请求时间的北京时间判断：高峰用配置单价，空闲时段（含法定节假日）按 50%。
    #[tokio::test]
    async fn cost_applies_per_model_pricing_and_the_peak_schedule() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let deepseek = store
            .create_model(&model_input(
                "deepseek",
                ModelPricing {
                    mode: PricingMode::DeepSeek,
                    input_per_million: Some(2.0),
                    output_per_million: Some(8.0),
                    cache_read_per_million: Some(0.04),
                    cache_write_per_million: Some(0.0),
                },
            ))
            .await
            .unwrap();
        let unpriced = store
            .create_model(&model_input("unpriced", ModelPricing::default()))
            .await
            .unwrap();

        // 2026-11-10 是周二：UTC 02:00 = 北京时间 10:00（高峰），UTC 12:00 = 20:00（空闲）。
        insert_call(
            &store,
            "peak",
            &deepseek.model_hash,
            beijing_ms(10, 2),
            1_000_000,
            0,
            0,
            0,
        )
        .await;
        insert_call(
            &store,
            "off-peak",
            &deepseek.model_hash,
            beijing_ms(10, 12),
            1_000_000,
            0,
            0,
            0,
        )
        .await;
        insert_call(
            &store,
            "output",
            &deepseek.model_hash,
            beijing_ms(10, 12),
            0,
            0,
            0,
            1_000_000,
        )
        .await;
        insert_call(
            &store,
            "cached",
            &deepseek.model_hash,
            beijing_ms(10, 12),
            0,
            1_000_000,
            0,
            0,
        )
        .await;
        insert_call(
            &store,
            "other",
            &unpriced.model_hash,
            beijing_ms(10, 12),
            500_000,
            0,
            0,
            0,
        )
        .await;

        let overview = store
            .overview(None, None, None, None, &PeakCalendar::default())
            .await
            .unwrap();
        let cost = overview.cost;
        // 高峰输入 2 元 + 空闲输入 1 元 + 空闲输出 4 元 + 空闲缓存读取 0.02 元
        assert!((cost.total - 7.02).abs() < 1e-9, "{cost:?}");
        assert!((cost.cache_read - 0.02).abs() < 1e-9);
        assert!((cost.cache_write - 0.0).abs() < 1e-9);
        assert_eq!(cost.unpriced_tokens, 500_000);
        assert_eq!(cost.models.len(), 2);
        let priced = cost.models.iter().find(|model| model.priced).unwrap();
        assert_eq!(
            priced.model_hash.as_deref(),
            Some(deepseek.model_hash.as_str())
        );
        assert_eq!(priced.input_tokens, 2_000_000);
        assert_eq!(priced.cache_read_tokens, 1_000_000);
        assert_eq!(priced.output_tokens, 1_000_000);
        assert_eq!(cost.models.iter().filter(|model| !model.priced).count(), 1);
    }

    /// 法定节假日全天按空闲时段计费，即使落在工作日的高峰时段。
    #[tokio::test]
    async fn holidays_are_always_off_peak() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let model = store
            .create_model(&model_input(
                "deepseek",
                ModelPricing {
                    mode: PricingMode::DeepSeek,
                    input_per_million: Some(2.0),
                    output_per_million: Some(8.0),
                    cache_read_per_million: Some(0.04),
                    cache_write_per_million: Some(0.0),
                },
            ))
            .await
            .unwrap();
        insert_call(
            &store,
            "holiday",
            &model.model_hash,
            beijing_ms(10, 2),
            1_000_000,
            0,
            0,
            0,
        )
        .await;
        let calendar = PeakCalendar::from_days_for_tests(&["2026-11-10"], &[]);
        let overview = store
            .overview(None, None, None, None, &calendar)
            .await
            .unwrap();
        assert!((overview.cost.total - 1.0).abs() < 1e-9);
    }
}
