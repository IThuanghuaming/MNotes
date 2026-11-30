"use client";

import { CircleAlert, CircleCheck, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { type ChangeEvent, type FormEvent, ViewTransition, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  modelLimits,
  type CatalogModel,
  type GatewayRate,
  type ModelCatalogResult,
  type ModelSettings,
  type ModelTest,
  type ModelView,
  type ResponseMode,
} from "@/lib/models";
import { profileLimits, type Profile } from "@/lib/profile";
import { GalaxyDateTime } from "./galaxy-calendar";
import {
  GalaxyAvatar,
  GalaxyCheckbox,
  GalaxyField,
  GalaxyGlassModal,
  GalaxyIconButton,
  GalaxyInput,
  GalaxyPrimaryButton,
  GalaxySegmented,
  GalaxySelect,
  GalaxySurfaceButton,
  GalaxyTextarea,
} from "./galaxy-ui";

export type SettingsTab = "models" | "profile" | "data";
type TestState = ModelTest | "running";
type CatalogState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; sourceKey: string; models: CatalogModel[] }
  | { status: "error"; sourceKey: string; message: string };

type ModelForm = {
  id?: string;
  keyHint?: string;
  savedBaseUrl?: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  responseMode: ResponseMode;
  timeoutSeconds: string;
  geminiTier?: "free" | "paid";
  gateway?: Partial<Record<keyof GatewayRate, string>>;
};

const gatewayFields = [
  ["source", "官方价格链接", "url"], ["currency", "币种（例如 USD）", "text"],
  ["tier", "计费档位", "text"], ["effectiveFrom", "生效时间", "datetime-local"],
  ["model", "计费模型 ID（网关返回的模型 ID）", "text"],
  ["input", "普通输入 / 百万 Token", "number"], ["output", "输出 / 百万 Token", "number"],
  ["cacheRead", "缓存读取 / 百万 Token", "number"], ["cacheWrite", "缓存写入 / 百万 Token", "number"],
  ["webCall", "联网工具 / 次", "number"],
] as const;

function modelHost(value: string) {
  try { return new URL(value).host; } catch { return ""; }
}

function localDateTime(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const blankModel: ModelForm = {
  name: "",
  baseUrl: "",
  apiKey: "",
  model: "",
  responseMode: "stream",
  timeoutSeconds: "45",
};

function normalizeUrlForKey(raw: string) {
  return raw.trim().replace(/\/+$/, "");
}

function catalogSourceKey(form: ModelForm) {
  const base = normalizeUrlForKey(form.baseUrl);
  const keyToken = form.apiKey.trim() || (form.id && form.savedBaseUrl === base ? `__saved__:${form.id}` : "");
  return `${base}|${keyToken}`;
}

async function call<T>(
  url: string,
  method: string,
  body: unknown,
  fallback: string,
  signal?: AbortSignal,
): Promise<{ data: T } | { error: string }> {
  try {
    const response = await fetch(
      url,
      body === undefined
        ? { method, signal }
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal,
          },
    );
    const data = await response.json();
    return response.ok ? { data } : { error: typeof data.error === "string" ? data.error : fallback };
  } catch {
    return { error: fallback };
  }
}

function TestResult({ result }: { result?: TestState }) {
  if (!result || result === "running") return null;
  return (
    <p className="model-test" data-ok={result.ok} role="status">
      {result.ok ? <CircleCheck size={15} /> : <CircleAlert size={15} />}
      <span>{result.ok ? `连接成功 · ${result.ms} 毫秒` : "连接失败"}</span>
      <small>{result.message}</small>
    </p>
  );
}

function Models() {
  const [data, setData] = useState<ModelSettings>();
  const [error, setError] = useState("");
  const [tests, setTests] = useState<Partial<Record<string, TestState>>>({});
  const [form, setForm] = useState<ModelForm>();
  const [formError, setFormError] = useState("");
  const [formTest, setFormTest] = useState<TestState>();
  const [catalog, setCatalog] = useState<CatalogState>({ status: "idle" });
  const [manualModelInput, setManualModelInput] = useState(false);
  const [removing, setRemoving] = useState<ModelView>();
  const [busy, setBusy] = useState(false);
  const catalogAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let ignore = false;
    void call<ModelSettings>("/api/settings/models", "GET", undefined, "读取模型配置失败，请刷新页面重试。").then(result => {
      if (ignore) return;
      if ("error" in result) setError(result.error);
      else setData(result.data);
    });
    return () => {
      ignore = true;
      catalogAbort.current?.abort();
    };
  }, []);

  async function apply(url: string, method: string, body?: unknown) {
    setBusy(true);
    const result = await call<ModelSettings>(url, method, body, "操作失败，请重试。");
    setBusy(false);
    if ("error" in result) return result.error;
    setData(result.data);
    return "";
  }

  async function test(id: string) {
    setTests(current => ({ ...current, [id]: "running" }));
    const result = await call<ModelTest>("/api/settings/models/test", "POST", { id }, "测试请求失败，请重试。");
    setTests(current => ({ ...current, [id]: "error" in result ? { ok: false, ms: 0, message: result.error } : result.data }));
  }

  const formBody = (model: ModelForm) => ({
    id: model.id,
    name: model.name,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.model,
    responseMode: model.responseMode,
    timeoutSeconds: Number(model.timeoutSeconds),
    billing: {
      geminiTier: model.geminiTier,
      gateway: model.gateway && Object.fromEntries(gatewayFields.map(([key, , type]) => {
        const value = model.gateway?.[key]?.trim();
        return [key, !value ? undefined : type === "number" ? Number(value) : type === "datetime-local" ? new Date(value).toISOString() : value];
      })),
    },
  });

  async function testForm(model: ModelForm) {
    setFormTest("running");
    const result = await call<ModelTest>("/api/settings/models/test", "POST", formBody(model), "测试请求失败，请重试。");
    setFormTest("error" in result ? { ok: false, ms: 0, message: result.error } : result.data);
  }

  async function loadCatalog(targetForm: ModelForm) {
    catalogAbort.current?.abort();
    const controller = new AbortController();
    catalogAbort.current = controller;
    const expectedKey = catalogSourceKey(targetForm);
    setCatalog({ status: "loading" });

    const result = await call<ModelCatalogResult>(
      "/api/settings/models/catalog",
      "POST",
      { id: targetForm.id, baseUrl: targetForm.baseUrl, apiKey: targetForm.apiKey },
      "获取模型列表失败，请检查接口地址与网络，或手动输入模型 ID。",
      controller.signal,
    );
    if (controller.signal.aborted) return;

    if ("error" in result) {
      setCatalog({ status: "error", sourceKey: expectedKey, message: result.error });
      return;
    }

    const list = result.data.models;
    setCatalog({ status: "loaded", sourceKey: expectedKey, models: list });
    setManualModelInput(list.length === 0);

    // 若当前未填模型 ID，或旧模型不在新接口的列表中且属于首次选择，默认选中第一项方便使用
    if (list.length > 0) {
      setForm(current => {
        if (!current || catalogSourceKey(current) !== expectedKey) return current;
        if (!current.model.trim()) {
          return { ...current, model: list[0].id };
        }
        return current;
      });
    }
  }

  async function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const message = await apply(
      form.id ? `/api/settings/models/${form.id}` : "/api/settings/models",
      form.id ? "PATCH" : "POST",
      formBody(form),
    );
    if (message) {
      setFormError(message);
    } else {
      setTests(current => ({ ...current, [form.id ?? ""]: undefined }));
      closeForm();
    }
  }

  function openForm(model?: ModelView) {
    catalogAbort.current?.abort();
    setFormError("");
    setFormTest(undefined);
    setCatalog({ status: "idle" });
    setManualModelInput(false);
    const initialForm: ModelForm = model
      ? {
          id: model.id,
          keyHint: model.keyHint,
          savedBaseUrl: normalizeUrlForKey(model.baseUrl),
          name: model.name,
          baseUrl: model.baseUrl,
          apiKey: "",
          model: model.model,
          responseMode: model.responseMode,
          timeoutSeconds: String(model.timeoutSeconds),
          geminiTier: model.billing?.geminiTier,
          gateway: model.billing?.gateway && Object.fromEntries(Object.entries(model.billing.gateway).map(([key, value]) =>
            [key, key === "effectiveFrom" ? localDateTime(String(value)) : String(value)])),
        }
      : blankModel;
    setForm(initialForm);
  }

  function closeForm() {
    catalogAbort.current?.abort();
    setCatalog({ status: "idle" });
    setForm(undefined);
  }

  function change(patch: Partial<ModelForm>) {
    setForm(current => {
      if (!current) return current;
      const next = { ...current, ...patch };
      if (next.baseUrl !== current.baseUrl || next.model !== current.model) {
        next.geminiTier = undefined;
        next.gateway = undefined;
      }
      // 当 API 地址或 API Key 发生变化时，立即清空之前接口对应的模型列表，防止误用过期列表！
      if ("baseUrl" in patch || "apiKey" in patch) {
        if (catalogSourceKey(next) !== catalogSourceKey(current)) {
          catalogAbort.current?.abort();
          setCatalog({ status: "idle" });
          // 若当前选中的模型来自旧接口下拉列表（而非编辑已有配置时保留的原模型），同步清空以防串用
          if (catalog.status === "loaded" && catalog.models.some(m => m.id === current.model)) {
            next.model = "";
          }
        }
      }
      return next;
    });
    setFormError("");
    setFormTest(undefined);
  }

  const activeCatalogModels =
    form && catalog.status === "loaded" && catalog.sourceKey === catalogSourceKey(form)
      ? catalog.models
      : null;

  const canFetchCatalog = Boolean(
    form &&
      form.baseUrl.trim() &&
      (form.apiKey.trim() || (form.id && form.savedBaseUrl === normalizeUrlForKey(form.baseUrl))),
  );

  function card(model: ModelView) {
    const active = data?.active === model.id;
    const result = tests[model.id];
    return (
      <article className="model-card" key={model.id} aria-label={model.name} data-active={active || undefined}>
        <header className="model-head">
          <h3>
            <span>{model.name}</span>
            {active && <span className="gx-badge">使用中</span>}
          </h3>
          <div className="model-actions">
            {!active && (
              <GalaxySurfaceButton
                type="button"
                disabled={busy}
                onClick={async () => setError(await apply("/api/settings/models", "PUT", { active: model.id }))}
              >
                设为当前
              </GalaxySurfaceButton>
            )}
            <GalaxySurfaceButton type="button" disabled={result === "running"} onClick={() => void test(model.id)}>
              {result === "running" ? "测试中…" : "测试连接"}
            </GalaxySurfaceButton>
                <GalaxyIconButton type="button" aria-label="编辑模型" title="编辑模型" onClick={() => openForm(model)}>
                  <Pencil size={15} />
                </GalaxyIconButton>
                <GalaxyIconButton type="button" aria-label="删除模型" title="删除模型" onClick={() => setRemoving(model)}>
                  <Trash2 size={15} />
                </GalaxyIconButton>
          </div>
        </header>
        <dl>
          <div><dt>模型</dt><dd title={model.model}>{model.model}</dd></div>
          <div><dt>接口</dt><dd title={model.baseUrl}>{model.baseUrl}</dd></div>
          <div><dt>密钥</dt><dd>{model.keyHint}</dd></div>
          <div><dt>响应</dt><dd>{model.responseMode === "stream" ? "流式" : "一次性"} · {model.timeoutSeconds} 秒超时</dd></div>
        </dl>
        <TestResult result={result} />
      </article>
    );
  }

  return (
    <section className="settings-section" aria-label="模型配置">
      <header className="section-header">
        <div>
          <h2>模型配置</h2>
          <p>添加模型并测试连接。AI 助手使用标记为「使用中」的模型。</p>
        </div>
        <GalaxyPrimaryButton type="button" onClick={() => openForm()}><Plus size={16} />添加模型</GalaxyPrimaryButton>
      </header>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!data && !error && <p className="gx-card card-empty">正在读取模型配置…</p>}
      {data && !data.active && (
        <p className="gx-card card-empty">{data.models.length ? "AI 尚未配置。请将一个已保存的模型设为当前。" : "AI 尚未配置。请添加模型并设为当前。"}</p>
      )}
      {!!data?.models.length && (
        <div className="model-list">
          {[...data.models].sort((a, b) => Number(b.id === data.active) - Number(a.id === data.active)).map(card)}
        </div>
      )}

      {form && (
        <GalaxyGlassModal
          title={form.id ? "编辑模型" : "添加模型"}
          subtitle="密钥仅保存在本机数据库中，页面只显示末四位。填写接口地址与密钥后可一键拉取可用模型列表。"
          onClose={closeForm}
          footer={
            <>
              <GalaxySurfaceButton
                type="button"
                className="gx-footer-start"
                disabled={formTest === "running"}
                onClick={() => void testForm(form)}
              >
                {formTest === "running" ? "测试中…" : "测试连接"}
              </GalaxySurfaceButton>
              <GalaxySurfaceButton type="button" onClick={closeForm}>取消</GalaxySurfaceButton>
              <GalaxyPrimaryButton type="submit" form="mnotes-model-form" disabled={busy}>保存</GalaxyPrimaryButton>
            </>
          }
        >
          <form id="mnotes-model-form" className="gx-form-grid" noValidate onSubmit={saveForm}>
            <GalaxyField label="名称" className="gx-field-wide">
              <GalaxyInput
                value={form.name}
                maxLength={modelLimits.name}
                placeholder="例如：DeepSeek / OpenAI 反代"
                autoFocus
                onChange={event => change({ name: event.target.value })}
              />
            </GalaxyField>

            <GalaxyField label="接口地址" className="gx-field-wide" hint="填写到 /v1 为止，例如 https://api.example.com/v1">
              <GalaxyInput
                value={form.baseUrl}
                maxLength={modelLimits.baseUrl}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                onChange={event => change({ baseUrl: event.target.value })}
              />
            </GalaxyField>

            <GalaxyField
              label="API Key"
              className="gx-field-wide"
              hint={
                form.id
                  ? form.savedBaseUrl === normalizeUrlForKey(form.baseUrl)
                    ? `留空则继续使用已保存的密钥（${form.keyHint}）`
                    : "接口地址已变更，请填写对应服务的 API Key 以拉取模型列表"
                  : undefined
              }
            >
              <GalaxyInput
                type="password"
                autoComplete="off"
                value={form.apiKey}
                maxLength={modelLimits.apiKey}
                placeholder={form.id ? "不修改" : "sk-..."}
                onChange={event => change({ apiKey: event.target.value })}
              />
            </GalaxyField>

            <div className="gx-field gx-field-wide">
              <div className="gx-field-row">
                <span className="gx-field-label" id="mnotes-model-id-label">模型 ID</span>
                <div className="model-catalog-tools">
                  {activeCatalogModels && activeCatalogModels.length > 0 && (
                    <button
                      type="button"
                      className="model-mode-switch"
                      onClick={() => setManualModelInput(v => !v)}
                    >
                      {manualModelInput ? "从列表选择" : "手动输入"}
                    </button>
                  )}
                  <GalaxySurfaceButton
                    type="button"
                    className="fetch-models-btn"
                    disabled={!canFetchCatalog || catalog.status === "loading"}
                    onClick={() => void loadCatalog(form)}
                  >
                    <RefreshCw size={13} className={catalog.status === "loading" ? "gx-spin" : undefined} />
                    {catalog.status === "loading"
                      ? "正在获取…"
                      : activeCatalogModels
                        ? "刷新模型列表"
                        : "获取模型列表"}
                  </GalaxySurfaceButton>
                </div>
              </div>

              {activeCatalogModels && activeCatalogModels.length > 0 && !manualModelInput ? (
                <GalaxySelect
                  ariaLabel="模型 ID"
                  searchable
                  searchPlaceholder="搜索模型 ID…"
                  emptyText="未找到匹配的模型，可点击右上角切换「手动输入」"
                  placeholder="请选择模型 ID"
                  value={form.model}
                  options={
                    activeCatalogModels.some(item => item.id === form.model) || !form.model.trim()
                      ? activeCatalogModels.map(item => ({
                          value: item.id,
                          label: item.id,
                          description: item.ownedBy ? `提供方：${item.ownedBy}` : undefined,
                        }))
                      : [
                          { value: form.model, label: `${form.model}（当前自定义）` },
                          ...activeCatalogModels.map(item => ({
                            value: item.id,
                            label: item.id,
                            description: item.ownedBy ? `提供方：${item.ownedBy}` : undefined,
                          })),
                        ]
                  }
                  onChange={model => change({ model })}
                />
              ) : (
                <GalaxyInput
                  aria-label="模型 ID"
                  value={form.model}
                  maxLength={modelLimits.model}
                  placeholder="例如：deepseek-chat（也可点击右上角获取模型列表）"
                  spellCheck={false}
                  onChange={event => change({ model: event.target.value })}
                />
              )}

              {catalog.status === "loaded" && catalog.sourceKey === catalogSourceKey(form) && (
                <small className="model-catalog-hint" data-empty={catalog.models.length === 0 || undefined} role="status">
                  {catalog.models.length > 0
                    ? `已获取 ${catalog.models.length} 个可用模型，支持在下拉框中搜索过滤，或切换手动输入。`
                    : "接口返回了空的模型列表，请直接手动输入模型 ID。"}
                </small>
              )}
              {catalog.status === "error" && catalog.sourceKey === catalogSourceKey(form) && (
                <small className="model-catalog-error" role="alert">
                  {catalog.message}
                </small>
              )}
            </div>

            <GalaxyField label="响应方式">
              <GalaxySelect
                ariaLabel="响应方式"
                value={form.responseMode}
                options={[
                  { value: "stream", label: "流式", description: "逐段实时输出生成结果" },
                  { value: "response", label: "一次性", description: "生成完成后整体展示" },
                ]}
                onChange={responseMode => change({ responseMode })}
              />
            </GalaxyField>
            <GalaxyField label="超时（秒）">
              <GalaxyInput
                type="number"
                min={modelLimits.minTimeout}
                max={modelLimits.maxTimeout}
                value={form.timeoutSeconds}
                onChange={event => change({ timeoutSeconds: event.target.value })}
              />
            </GalaxyField>
            {modelHost(form.baseUrl) === "generativelanguage.googleapis.com" &&
              <GalaxyField label="Gemini API 计费档位">
                <GalaxySelect<"" | "free" | "paid"> ariaLabel="Gemini API 计费档位" value={form.geminiTier ?? ""}
                  options={[{ value: "", label: "未知" }, { value: "free", label: "免费" }, { value: "paid", label: "付费" }]}
                  onChange={tier => change({ geminiTier: tier || undefined })} />
              </GalaxyField>}
            {!!modelHost(form.baseUrl) && !["api.openai.com", "api.anthropic.com", "api.deepseek.com", "generativelanguage.googleapis.com"].includes(modelHost(form.baseUrl)) &&
              <fieldset className="gx-field-wide gateway-billing">
                <legend>网关费率</legend>
                <label className="gx-check-label"><GalaxyCheckbox checked={!!form.gateway} onChange={event => change({
                  gateway: event.target.checked ? { currency: "USD", effectiveFrom: localDateTime(new Date().toISOString()) } : undefined,
                })} /> 使用网关公布的费率</label>
                {form.gateway && <div className="gateway-rate-fields">{gatewayFields.map(([key, label, type]) => (
                  <GalaxyField key={key} label={label}>
                    {type === "datetime-local" ? (
                      <GalaxyDateTime label={label} value={form.gateway?.effectiveFrom ?? ""}
                        onChange={value => change({ gateway: { ...form.gateway, effectiveFrom: value } })} />
                    ) : <GalaxyInput aria-label={label} type={type} min={type === "number" ? 0 : undefined}
                      step={type === "number" ? "any" : undefined}
                      required={["source", "currency", "tier", "input", "output"].includes(key)}
                      value={form.gateway?.[key] ?? ""}
                      onChange={event => change({ gateway: { ...form.gateway, [key]: event.target.value } })} />}
                  </GalaxyField>
                ))}</div>}
              </fieldset>}
            {formError && <p className="inline-error gx-field-wide" role="alert">{formError}</p>}
            {formTest && formTest !== "running" && <div className="gx-field-wide"><TestResult result={formTest} /></div>}
          </form>
        </GalaxyGlassModal>
      )}

      {removing && (
        <GalaxyGlassModal
          title="删除模型"
          subtitle={`「${removing.name}」的配置和密钥将从本机删除。`}
          onClose={() => setRemoving(undefined)}
          footer={
            <>
              <GalaxySurfaceButton type="button" autoFocus onClick={() => setRemoving(undefined)}>取消</GalaxySurfaceButton>
              <GalaxyPrimaryButton
                type="button"
                className="gx-btn-danger"
                disabled={busy}
                onClick={async () => {
                  setError(await apply(`/api/settings/models/${removing.id}`, "DELETE"));
                  setRemoving(undefined);
                }}
              >
                <Trash2 size={14} />删除
              </GalaxyPrimaryButton>
            </>
          }
        >
          {null}
        </GalaxyGlassModal>
      )}
    </section>
  );
}

function ProfileForm({ onSaved }: { onSaved: (profile: Profile) => void }) {
  const [draft, setDraft] = useState<Profile>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let ignore = false;
    void call<Profile>("/api/settings/profile", "GET", undefined, "读取个人资料失败，请刷新页面重试。").then(result => {
      if (ignore) return;
      if ("error" in result) setError(result.error);
      else setDraft(result.data);
    });
    return () => { ignore = true; };
  }, []);

  const change = (patch: Partial<Profile>) => {
    setDraft(current => current && { ...current, ...patch });
    setNotice("");
  };

  async function pickAvatar(event: ChangeEvent<HTMLInputElement>) {
    const image = event.target.files?.[0];
    event.target.value = "";
    if (!image) return;
    try {
      const bitmap = await createImageBitmap(image);
      const side = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 256, 256);
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
      bitmap.close();
      change({ avatar: canvas.toDataURL("image/jpeg", 0.86) });
      setError("");
    } catch {
      setError("无法读取这张图片，请换一张 PNG、JPEG 或 WebP 图片。");
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError("");
    const result = await call<Profile>("/api/settings/profile", "PUT", draft, "保存个人资料失败，请重试。");
    setBusy(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setDraft(result.data);
    onSaved(result.data);
    setNotice("个人资料已保存");
  }

  return (
    <section className="settings-section" aria-label="个人资料">
      <header className="section-header">
        <div>
          <h2>个人资料</h2>
          <p>昵称和头像会显示在侧边栏底部。资料只保存在本机。</p>
        </div>
      </header>
      {!draft && <p className={error ? "inline-error" : "gx-card card-empty"} role={error ? "alert" : undefined}>{error || "正在读取个人资料…"}</p>}
      {draft && (
        <form className="gx-card settings-card" noValidate onSubmit={save}>
          <div className="avatar-row">
            <GalaxyAvatar name={draft.name} src={draft.avatar} size={72} />
            <div>
              <strong>头像</strong>
              <p>支持 PNG、JPEG 或 WebP，会居中裁剪为正方形。</p>
              <div className="avatar-actions">
                <GalaxySurfaceButton type="button" onClick={() => file.current?.click()}><Upload size={14} />上传头像</GalaxySurfaceButton>
                {draft.avatar && <GalaxySurfaceButton type="button" onClick={() => change({ avatar: "" })}>移除头像</GalaxySurfaceButton>}
                <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="选择头像图片" onChange={pickAvatar} />
              </div>
            </div>
          </div>
          <div className="gx-form-grid">
            <GalaxyField label="昵称">
              <GalaxyInput value={draft.name} maxLength={profileLimits.name} placeholder="怎么称呼你"
                onChange={event => change({ name: event.target.value })} />
            </GalaxyField>
            <GalaxyField label="身份">
              <GalaxyInput value={draft.headline} maxLength={profileLimits.headline} placeholder="例如：Java 学习者"
                onChange={event => change({ headline: event.target.value })} />
            </GalaxyField>
            <GalaxyField label="邮箱" className="gx-field-wide">
              <GalaxyInput type="email" value={draft.email} maxLength={profileLimits.email} placeholder="name@example.com"
                onChange={event => change({ email: event.target.value })} />
            </GalaxyField>
            <GalaxyField label="简介" className="gx-field-wide" hint={`${draft.bio.length}/${profileLimits.bio}`}>
              <GalaxyTextarea value={draft.bio} maxLength={profileLimits.bio} rows={4}
                placeholder="介绍一下自己，或写下正在学习的方向" onChange={event => change({ bio: event.target.value })} />
            </GalaxyField>
          </div>
          {error && <p className="inline-error" role="alert">{error}</p>}
          <footer className="settings-actions">
            <span role="status">{notice}</span>
            <GalaxyPrimaryButton type="submit" disabled={busy}>保存资料</GalaxyPrimaryButton>
          </footer>
        </form>
      )}
    </section>
  );
}

// 桌面版专有的设置：笔记库的位置、备份和导入，以及版本更新。确认和结果提示由桌面程序的对话框给出。
type DesktopInfo = Awaited<ReturnType<MNotesDesktopBridge["getInfo"]>>;
type UpdateResult = Awaited<ReturnType<MNotesDesktopBridge["checkForUpdates"]>>;

function updateText(result: UpdateResult) {
  if (result.status === "latest") return "已经是最新版本。";
  if (result.status === "downloading") return `发现新版本 ${result.version}，正在后台下载，完成后会提示重启。`;
  if (result.status === "downloaded") return `新版本 ${result.version} 已经下载好，重启 MNotes 后生效。`;
  if (result.status === "error") return `检查更新没有成功：${result.message}`;
  return result.message ?? "";
}

function DesktopSettings({ desktop }: { desktop: MNotesDesktopBridge }) {
  const [info, setInfo] = useState<DesktopInfo>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [update, setUpdate] = useState("");

  useEffect(() => {
    let current = true;
    void desktop.getInfo().then(value => { if (current) setInfo(value); }, () => {});
    return () => { current = false; };
  }, [desktop]);

  async function run(action: () => Promise<string | null | void>) {
    setBusy(true);
    setNotice("");
    try {
      const file = await action();
      if (file) setNotice("已备份到 " + file);
    } catch {
      // 失败原因已由桌面程序的对话框说明。
    } finally {
      setBusy(false);
    }
  }

  async function checkUpdates() {
    setBusy(true);
    setUpdate("正在检查…");
    try {
      setUpdate(updateText(await desktop.checkForUpdates()));
    } catch {
      setUpdate("检查更新没有成功，请稍后再试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-stack">
      <section className="settings-section" aria-label="数据与备份">
        <header className="section-header">
          <div>
            <h2>数据与备份</h2>
            <p>桌面版的笔记库保存在这台电脑上，和网页版的笔记库分开。</p>
          </div>
        </header>
        <ul className="gx-card data-actions">
          <li>
            <div>
              <strong>数据位置</strong>
              <p className="data-path">{info?.dataDir ?? "正在读取…"}</p>
            </div>
            <div className="data-buttons">
              <GalaxySurfaceButton type="button" onClick={() => void desktop.openDataFolder()}>打开文件夹</GalaxySurfaceButton>
              <GalaxySurfaceButton type="button" disabled={busy} onClick={() => void run(desktop.changeDataLocation)}>更改位置…</GalaxySurfaceButton>
            </div>
          </li>
          <li>
            <div>
              <strong>备份当前笔记库</strong>
              <p>生成一份完整的副本，保存在数据位置的 backups 目录里。</p>
            </div>
            <GalaxySurfaceButton type="button" disabled={busy} onClick={() => void run(desktop.backupLibrary)}>立即备份</GalaxySurfaceButton>
          </li>
          <li>
            <div>
              <strong>导入笔记库快照</strong>
              <p>用一份旧笔记库的快照或备份整体替换当前的笔记。替换前会核对内容，并自动备份现有的笔记库。</p>
            </div>
            <GalaxySurfaceButton type="button" disabled={busy} onClick={() => void run(desktop.importLibrary)}>选择文件…</GalaxySurfaceButton>
          </li>
        </ul>
        <p className="data-notice" role="status">{notice}</p>
      </section>

      <section className="settings-section" aria-label="版本与更新">
        <header className="section-header">
          <div>
            <h2>版本与更新</h2>
            <p>{info?.updateUnavailable
              ? "升级时安装新版本，覆盖原来的程序即可，笔记库不受影响。"
              : "有新版本时会在后台下载，下载好后提示重启。更新不会改动笔记库。"}</p>
          </div>
        </header>
        <ul className="gx-card data-actions">
          <li>
            <div>
              <strong>当前版本 {info?.version ?? ""}</strong>
              <p role="status">{update || info?.updateUnavailable || "启动后会自动检查更新。"}</p>
            </div>
            {info && !info.updateUnavailable && (
              <GalaxySurfaceButton type="button" disabled={busy} onClick={() => void checkUpdates()}>检查更新</GalaxySurfaceButton>
            )}
          </li>
        </ul>
      </section>
    </div>
  );
}

const noSubscription = () => () => {};

export function Settings({ tab, onTab, onProfile }: {
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  onProfile: (profile: Profile) => void;
}) {
  // 桌面桥接只在 Electron 里存在。服务端渲染和浏览器里都当作没有，避免水合不一致。
  const desktop = useSyncExternalStore(noSubscription, () => window.mnotesDesktop, () => undefined);
  const shown: SettingsTab = tab === "data" && !desktop ? "models" : tab;
  return (
    <main className="page" aria-label="设置">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>设置</h1>
            <p>{desktop ? "管理 AI 模型、个人资料和桌面版。" : "管理 AI 模型和个人资料。"}</p>
          </div>
          <GalaxySegmented label="设置分类" value={shown} onChange={onTab}
            options={[
              { value: "models", label: "模型配置" },
              { value: "profile", label: "个人资料" },
              ...(desktop ? [{ value: "data" as const, label: "桌面版" }] : []),
            ]} />
        </header>
        <ViewTransition key={shown} enter="page-enter" exit="page-exit" default="none">
          <div>
            {shown === "models" ? <Models /> : shown === "profile" ? <ProfileForm onSaved={onProfile} /> : <DesktopSettings desktop={desktop!} />}
          </div>
        </ViewTransition>
      </div>
    </main>
  );
}
