export type ResponseMode = "stream" | "response";
export type GatewayRate = {
  source: string; currency: string; tier: string; effectiveFrom: string;
  model?: string;
  input: number; output: number; cacheRead?: number; cacheWrite?: number; webCall?: number;
};
export type ModelBilling = { geminiTier?: "free" | "paid"; gateway?: GatewayRate };

export type ModelView = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  responseMode: ResponseMode;
  timeoutSeconds: number;
  keyHint: string;
  billing?: ModelBilling;
};

export type ModelSettings = { active: string; models: ModelView[] };
export type ModelTest = { ok: boolean; ms: number; message: string };
export type CatalogModel = { id: string; ownedBy?: string };
export type ModelCatalogResult = { models: CatalogModel[] };

export const modelLimits = { name: 40, baseUrl: 2048, apiKey: 500, model: 200, minTimeout: 5, maxTimeout: 180 };
