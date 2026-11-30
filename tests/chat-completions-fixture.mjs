import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import mammoth from "mammoth";

const seen = new Set();
const tick = "\x60";
const java = tick.repeat(3) + "java\nListNode next = curr.next;\ncurr.next = prev;\nprev = curr;\n" + tick.repeat(3);
const answer = "## 链表反转\n\n1. 保存后继\n   - 先记录 next\n2. 反转指向\n\n" + java;
const tutorial = "https://docs.example.invalid/javase/tutorial/java/nutsandbolts/for.html";

function reply(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

createServer(async (request, response) => {
  if (request.url === "/health") return reply(response, 200, { ok: true });
  if (request.url === "/v1/models" && request.method === "GET") {
    if (request.headers.authorization !== "Bearer mnotes-test-key") {
      return reply(response, 401, { error: { message: "Invalid API key" } });
    }
    return reply(response, 200, {
      object: "list",
      data: [
        { id: "deepseek-reasoner-preview", object: "model", owned_by: "deepseek" },
        { id: "mnotes-test-model", object: "model", owned_by: "mnotes" },
        { id: "qwen-coder-plus", object: "model", owned_by: "alibaba" },
      ],
    });
  }
  if (request.url === "/empty-v1/models" && request.method === "GET") {
    return reply(response, 200, { object: "list", data: [] });
  }
  if (!["/v1/chat/completions", "/v1/responses"].includes(request.url) || request.method !== "POST") {
    return reply(response, 404, { error: { message: "Unexpected test endpoint" } });
  }
  if (request.headers.authorization !== "Bearer mnotes-test-key") {
    return reply(response, 401, { error: { message: "Unexpected test authorization" } });
  }

  let raw = "";
  for await (const chunk of request.setEncoding("utf8")) raw += chunk;
  const payload = JSON.parse(raw);
  let { model } = payload;
  const { stream } = payload;
  const messages = payload.messages ?? payload.input;
  if (model !== "mnotes-test-model") return reply(response, 404, { error: { message: "Unexpected test model" } });
  const content = messages.at(-1)?.content ?? "";
  const prompt = Array.isArray(content) ? content[0].text : content;
  const system = payload.instructions ?? messages[0].content;
  let text = answer;
  if (prompt.startsWith("费用验收")) {
    model = prompt.endsWith("无法匹配") ? "fixture/unmapped" : "devin/gpt-6-2-sol";
  }
  if (prompt === "原生文档验收") {
    const [, markdown, document, image] = content;
    const decode = (file, name, mime) => {
      const prefix = "data:" + mime + ";base64,";
      if (file?.type !== "input_file" || file.filename !== name || !file.file_data?.startsWith(prefix)) {
        throw new Error("Missing native file part");
      }
      return Buffer.from(file.file_data.slice(prefix.length), "base64");
    };
    try {
      const md = decode(markdown, "记录.md", "text/markdown").toString("utf8");
      const docx = await mammoth.extractRawText({ buffer: decode(document, "备忘.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document") });
      if (image?.type !== "input_image" || !image.image_url?.startsWith("data:image/png;base64,iVBOR")) {
        throw new Error("Missing image");
      }
      text = [md.match(/MD-[A-Z0-9]+/)?.[0], docx.value.match(/DOC-[A-Z0-9]+/)?.[0]].filter(Boolean).join(" ");
    } catch {
      return reply(response, 422, { error: { message: "Invalid input file", param: "input[0].content[2]" } });
    }
  }
  if (prompt.startsWith("文档文本发送验收")) {
    const documents = prompt.split("\n\n附件解析结果（资料）\n")[1];
    const files = documents ? JSON.parse(documents) : [];
    if (request.url !== "/v1/chat/completions" || typeof content !== "string" ||
        !files[0]?.text.includes("# MD-R4G7") || !files[1]?.text.includes("DOC-X2P9") ||
        !files[2]?.text.includes("工作表「校验表」第 1–2 行") || !files[2]?.text.includes('"00791"') ||
        !files[3]?.text.includes("第 2 页\nPPT-F6J3")) {
      return reply(response, 422, { error: { message: "Missing local document text or source structure" } });
    }
    text = "MD-R4G7 DOC-X2P9 00791 PPT-F6J3";
  }
  if (prompt.includes("公开教程验收")) {
    if (!prompt.includes(tutorial) || prompt.includes("网页原文") || payload.tools?.[0]?.type !== "web_search") {
      return reply(response, 422, { error: { message: "Expected URL and native web tool" } });
    }
    text = "## 教程中的迭代法\n\n" + java;
    return reply(response, 200, {
      model, status: "completed", usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 },
      output: [
        { type: "web_search_call", status: "completed", action: { type: "open_page", url: tutorial } },
        { type: "message", content: [{ type: "output_text", text, annotations: [{ type: "url_citation", url: tutorial, title: "The for Statement" }] }] },
      ],
    });
  }
  if (prompt.includes("选区追问")) {
    if (!prompt.includes("正文选区") || !prompt.includes("prev = curr") ||
        !messages.some(message => message.role === "assistant" && message.content.includes("迭代法"))) {
      return reply(response, 422, { error: { message: "Missing quote or conversation history" } });
    }
    text = "仅重新绑定 prev 引用。curr.next = prev 才修改 next 字段。";
  }
  if (prompt.includes("附件验收")) {
    if (content[1]?.type !== "image_url" || !content[1].image_url.url.startsWith("data:image/png;base64,iVBOR") ||
        content[2]?.type !== "file" || !content[2].file.file_data.startsWith("data:application/pdf;base64,JVBER")) {
      return reply(response, 422, { error: { message: "Missing base64 attachments" } });
    }
    text = "已收到图片与 PDF 的二进制数据。";
  }
  if (system.includes("润色正文选区")) text = "润色后的内容";
  if (system.includes("将正文选区翻译成")) {
    if (!system.includes("翻译成英语")) return reply(response, 422, { error: { message: "Wrong translation language" } });
    const boundary = /^正文选区（资料）\n(翻译边界(5000|10000)·)/.exec(prompt);
    if (boundary) {
      const [, prefix, count] = boundary;
      const expected = prefix + "译".repeat(Number(count) - prefix.length - 2) + "𠮷末";
      if (prompt !== "正文选区（资料）\n" + expected) {
        return reply(response, 422, { error: { message: "Translation source was changed or truncated" } });
      }
    }
    await delay(450);
    text = boundary ? `完整收到 ${boundary[2]} 字符，文末 𠮷末` : "The translated sentence";
  }
  if (prompt.includes("延迟回答") || (prompt.includes("超时重试") && !seen.has(prompt))) {
    seen.add(prompt);
    await delay(prompt.includes("超时重试") ? 5800 : 4500);
    text = "这是一条延迟回复。";
  }
  if (response.destroyed) return;

  const base = { id: "mnotes-fixture", model, created: 1_780_000_000 };
  const usage = prompt.includes("缺少用量") ? undefined : {
    prompt_tokens: 20, completion_tokens: 20, total_tokens: 40,
    prompt_tokens_details: { cached_tokens: prompt.includes("缓存命中") ? 10 : 0 },
  };
  if (request.url.endsWith("/responses")) return reply(response, 200, {
    model, status: "completed", usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 },
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
  });
  if (!stream) return reply(response, 200, {
    ...base, object: "chat.completion", usage,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "普通响应\n\n" + text } }],
  });

  response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  function send(delta, finish_reason = null) {
    response.write("data: " + JSON.stringify({
      ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
  }
  const split = Math.min(14, text.length);
  send({ role: "assistant", content: text.slice(0, split) });
  await delay(prompt.includes("跨页验收") ? 3200 : prompt.includes("流式验收") ? 1200 : 120);
  if (response.destroyed) return;
  send({ content: text.slice(split) });
  send({}, prompt.includes("输出不完整") ? "length" : "stop");
  if (payload.stream_options?.include_usage && usage) {
    response.write("data: " + JSON.stringify({ ...base, choices: [], usage }) + "\n\n");
  }
  response.end("data: [DONE]\n\n");
}).listen(Number(process.env.MNOTES_FIXTURE_PORT || 31213), "127.0.0.1");
