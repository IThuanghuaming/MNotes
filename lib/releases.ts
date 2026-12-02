import compare from "semver/functions/compare";
import manifest from "../package.json";

export const webBuildVersion = manifest.version;
export const repositoryUrl = "https://github.com/IThuanghuaming/MNotes";
const latestReleaseUrl = "https://api.github.com/repos/IThuanghuaming/MNotes/releases/latest";

export type ReleaseCheck =
  | { status: "latest" | "empty" | "error" }
  | { status: "available"; version: string; url: string };

export async function checkForRelease(currentVersion: string): Promise<ReleaseCheck> {
  try {
    const response = await fetch(latestReleaseUrl, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) return { status: "empty" };
    if (!response.ok) return { status: "error" };

    const release = await response.json();
    const tag = release.tag_name;
    if (typeof tag !== "string" || release.draft || release.prerelease) return { status: "error" };
    if (compare(tag, currentVersion) <= 0) return { status: "latest" };
    return {
      status: "available",
      version: tag.replace(/^v/, ""),
      url: `${repositoryUrl}/releases/tag/${encodeURIComponent(tag)}`,
    };
  } catch {
    return { status: "error" };
  }
}
