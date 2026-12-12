import { inShotHost } from "@/api/shot";
import { PageCaptureContext } from "@/components/plugin/pageCapture";
import { PluginSurfaceBody } from "@/components/plugin/PluginSurface";
import { useShotStage } from "./stageStore";

/** The shot page's one surface, filling the window. */
export function Stage() {
  const stage = useShotStage((s) => s.stage);
  const capture = useShotStage((s) => s.capture);
  // Mount a custom page only once its first model has the published theme.
  if (!stage || (inShotHost() && !capture)) return null;
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-cf-surface text-cf-text" data-testid="shot-stage">
      <PageCaptureContext.Provider value={capture}>
        <PluginSurfaceBody key={stage.watchKey} watchKey={stage.watchKey} plugin={stage.target.plugin} surface={stage.target.surface} context={stage.target.context} />
      </PageCaptureContext.Provider>
    </div>
  );
}
