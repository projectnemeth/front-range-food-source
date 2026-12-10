"use client";
import dynamic from "next/dynamic";
// Browser only: the default distribution date comes from the coordinator's clock.
const PackingManage = dynamic(() => import("./PackingManage"), { ssr: false });
export default function ManageClient() {
  return <PackingManage />;
}
