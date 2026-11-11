import type { ModelPricing, PricingMode } from "../../shared/api";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { Select } from "../../shared/ui/Select";
import styles from "./CursorSettings.module.scss";

/** 模型编辑器中的定价草稿：数字以字符串保存，便于输入过程中出现空值或小数点。 */
export type CursorPricingDraft = {
  mode: PricingMode;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
};

export const emptyPricingDraft = (): CursorPricingDraft => ({
  mode: "none",
  input: "",
  output: "",
  cacheRead: "",
  cacheWrite: "",
});

const text = (value: number | null) => value === null ? "" : String(value);

export function pricingDraft(pricing: ModelPricing): CursorPricingDraft {
  return {
    mode: pricing.mode,
    input: text(pricing.input_per_million),
    output: text(pricing.output_per_million),
    cacheRead: text(pricing.cache_read_per_million),
    cacheWrite: text(pricing.cache_write_per_million),
  };
}

/** `none` 模式清空单价；其余模式要求四项单价都是非负数。 */
export function pricingFromDraft(draft: CursorPricingDraft): ModelPricing {
  if (draft.mode === "none") {
    return { mode: "none", input_per_million: null, output_per_million: null, cache_read_per_million: null, cache_write_per_million: null };
  }
  return {
    mode: draft.mode,
    input_per_million: parsePrice(draft.input, t("输入价格")),
    output_per_million: parsePrice(draft.output, t("输出价格")),
    cache_read_per_million: parsePrice(draft.cacheRead, t("缓存读取价格")),
    cache_write_per_million: parsePrice(draft.cacheWrite, t("缓存写入价格")),
  };
}

function parsePrice(value: string, label: string) {
  const trimmed = value.trim();
  const price = Number(trimmed);
  if (!trimmed || !Number.isFinite(price) || price < 0) {
    throw new Error(t("{label}必须是大于等于 0 的数字（元 / 百万 Token）", { label }));
  }
  return price;
}

export function CursorModelPricing({ draft, onChange }: {
  draft: CursorPricingDraft;
  onChange: (draft: CursorPricingDraft) => void;
}) {
  const set = (patch: Partial<CursorPricingDraft>) => onChange({ ...draft, ...patch });
  const hint = draft.mode === "deepseek"
    ? t("填写高峰单价，单位：元 / 百万 Token。北京时间周一至周五 9:00–12:00、14:00–18:00 为高峰；法定节假日、周末与其余时段按 50% 计费。")
    : t("填写固定单价，单位：元 / 百万 Token。首页价值估算按各模型的单价与用量计算。");

  return <div className={`${styles.fullWidth} ${styles.pricingBlock}`}>
    <div className={styles.pricingHeader}>
      <span>{t("Token 定价")}</span>
      <Select
        ariaLabel={t("计价方式")}
        value={draft.mode}
        options={[
          { value: "none", label: t("不定价") },
          { value: "fixed", label: t("固定单价") },
          { value: "deepseek", label: t("DeepSeek 峰谷") },
        ]}
        onChange={(mode) => set({ mode: mode as PricingMode })}
      />
    </div>
    {draft.mode !== "none" && <div className={styles.pricingFields}>
      <FormField label={t("输入价格（元/1M）")} hint={t("缓存未命中的输入 Token 单价。")}>
        <TextInput type="number" min={0} step="any" value={draft.input} onChange={(event) => set({ input: event.target.value })} />
      </FormField>
      <FormField label={t("输出价格（元/1M）")}>
        <TextInput type="number" min={0} step="any" value={draft.output} onChange={(event) => set({ output: event.target.value })} />
      </FormField>
      <FormField label={t("缓存读取价格（元/1M）")} hint={t("缓存命中时读取的输入 Token 单价。")}>
        <TextInput type="number" min={0} step="any" value={draft.cacheRead} onChange={(event) => set({ cacheRead: event.target.value })} />
      </FormField>
      <FormField label={t("缓存写入价格（元/1M）")} hint={t("写入缓存时的 Token 单价，填 0 表示免费。")}>
        <TextInput type="number" min={0} step="any" value={draft.cacheWrite} onChange={(event) => set({ cacheWrite: event.target.value })} />
      </FormField>
    </div>}
    <small className={styles.pricingHint}>{hint}</small>
  </div>;
}
