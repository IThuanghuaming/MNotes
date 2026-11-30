import { isRecord } from "./read-json";

export type Profile = { name: string; headline: string; email: string; bio: string; avatar: string };

export const emptyProfile: Profile = { name: "", headline: "", email: "", bio: "", avatar: "" };
export const profileLimits = { name: 40, headline: 60, email: 120, bio: 300, avatar: 300_000 };

const avatarPattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseProfile(data: unknown): Profile | string {
  if (!isRecord(data)) return "个人资料格式无效。";
  const profile = { ...emptyProfile };
  for (const key of ["name", "headline", "email", "bio", "avatar"] as const) {
    const value = data[key];
    if (typeof value !== "string" || value.length > profileLimits[key]) return "个人资料格式无效或内容过长。";
    profile[key] = key === "avatar" ? value : value.trim();
  }
  if (profile.email && !emailPattern.test(profile.email)) return "请输入有效的邮箱地址。";
  if (profile.avatar && !avatarPattern.test(profile.avatar)) return "头像须为 PNG、JPEG 或 WebP 图片。";
  return profile;
}
