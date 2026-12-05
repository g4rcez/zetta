import { t } from "@/i18n";

/**
 * The words @xyflow/react itself puts on a read-only canvas, for the organization chart and a room's canvas. They are the same words
 * as on the workflow canvas, so they live with it in `studio:canvas.flowLibrary`.
 */
export const flowLabels = () => ({
  "node.a11yDescription.default": t("studio:canvas.flowLibrary.nodeHelp"),
  "node.a11yDescription.keyboardDisabled": t("studio:canvas.flowLibrary.nodeKeyboardHelp"),
  "edge.a11yDescription.default": t("studio:canvas.flowLibrary.edgeHelp"),
  "controls.ariaLabel": t("studio:canvas.flowLibrary.controls"),
  "controls.zoomIn.ariaLabel": t("studio:canvas.flowLibrary.zoomIn"),
  "controls.zoomOut.ariaLabel": t("studio:canvas.flowLibrary.zoomOut"),
  "controls.fitView.ariaLabel": t("studio:canvas.flowLibrary.fitView"),
  "controls.interactive.ariaLabel": t("studio:canvas.flowLibrary.interactive"),
  "minimap.ariaLabel": t("studio:canvas.flowLibrary.miniMap"),
  "handle.ariaLabel": t("studio:canvas.flowLibrary.handle"),
});
