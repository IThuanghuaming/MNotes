import type { Metadata } from "next";
import { Suspense } from "react";
import { SettingsView } from "@/components/workspace";

export const metadata: Metadata = {
  title: "设置 · MNotes",
};

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsView />
    </Suspense>
  );
}
