import { useSettingValue } from "@/stores/settings";

/**
 * After projects.branch_naming's words, only while automatic naming is off: no model call
 * names the branch then.
 */
export function BranchNamingOff() {
  const autoName = useSettingValue("threads.auto_name");
  const mode = useSettingValue("projects.branch_naming");
  if (autoName !== "false") return null;
  return mode === "prefix" ? " With automatic naming off, the slug comes from the thread's name." : " With automatic naming off, branches are named cf/<thread id>.";
}
