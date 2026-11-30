declare module "mammoth" {
  export function convertToHtml(
    input: { buffer: Buffer },
    options?: Record<string, unknown>,
  ): Promise<{ value: string; messages: { type: string; message: string }[] }>;
  export function extractRawText(input: { buffer: Buffer }): Promise<{ value: string }>;
}

declare module "word-extractor" {
  export default class WordExtractor {
    extract(input: Buffer | string): Promise<{
      getBody(): string;
      getHeaders(options?: { includeFooters?: boolean }): string;
    }>;
  }
}
