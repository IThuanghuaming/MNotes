import type { Metadata } from "next";
import { DashboardView } from "@/components/workspace";

export const metadata: Metadata = {
  title: "看板 · MNotes",
};

export default function DashboardPage() {
  return <DashboardView />;
}
