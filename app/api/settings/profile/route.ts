import { readSetting, writeSetting } from "@/lib/db";
import { emptyProfile, parseProfile, type Profile } from "@/lib/profile";
import { readJson } from "@/lib/read-json";

export const runtime = "nodejs";

export function GET() {
  return Response.json({ ...emptyProfile, ...readSetting<Profile>("profile") }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 512 * 1024);
  } catch {
    return Response.json({ error: "个人资料格式无效或头像过大。" }, { status: 400 });
  }
  const profile = parseProfile(data);
  if (typeof profile === "string") return Response.json({ error: profile }, { status: 400 });
  writeSetting("profile", profile);
  return Response.json(profile);
}
