-- 为每个模型配置独立的 Token 定价，用于首页价值估算（人民币 / 百万 Token）。
-- pricing_mode = 'none' 表示未定价，四个单价同时为 NULL。
ALTER TABLE model_configs
    ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'none'
        CHECK (pricing_mode IN ('none', 'fixed', 'deepseek'));
ALTER TABLE model_configs ADD COLUMN price_input_per_million REAL;
ALTER TABLE model_configs ADD COLUMN price_output_per_million REAL;
ALTER TABLE model_configs ADD COLUMN price_cache_read_per_million REAL;
ALTER TABLE model_configs ADD COLUMN price_cache_write_per_million REAL;

-- 已按 DeepSeek 官方接口配置的模型补齐官方高峰单价（空闲时段按 50%，缓存写入免费）。
UPDATE model_configs
SET pricing_mode = 'deepseek',
    price_input_per_million = CASE model_id
        WHEN 'deepseek-v4-pro' THEN 9.0
        ELSE 2.0
    END,
    price_output_per_million = CASE model_id
        WHEN 'deepseek-v4-pro' THEN 27.0
        ELSE 8.0
    END,
    price_cache_read_per_million = CASE model_id
        WHEN 'deepseek-v4-pro' THEN 0.3
        ELSE 0.04
    END,
    price_cache_write_per_million = 0.0
WHERE model_id IN ('deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-flash')
  AND base_url LIKE '%api.deepseek.com%';
