import { CpuIcon, FlaskIcon, GlobeIcon, LightningIcon } from "@phosphor-icons/react";

import claudeCode from "@/assets/engines/claude-code.svg";
import codex from "@/assets/engines/codex.svg";
import cursor from "@/assets/engines/cursor.svg";
import deepseek from "@/assets/engines/deepseek.svg";
import hermes from "@/assets/engines/hermes.svg";
import omp from "@/assets/engines/omp.svg";
import opencode from "@/assets/engines/opencode.svg";
import pi from "@/assets/engines/pi.svg";

/**
 * Each engine's own mark: Claude Code, Codex, Cursor, OpenCode, DeepSeek and Hermes from the lobe-icons set (MIT), OMP and Pi from
 * their projects. `own`: the mark carries its colours. `text`: a one-colour mark, painted with the text colour so that it reads on
 * every theme (as an image it would be black).
 */
const MARKS: Record<string, { src: string; paint: "own" | "text" }> = {
  "claude-code": { src: claudeCode, paint: "own" },
  codex: { src: codex, paint: "own" },
  cursor: { src: cursor, paint: "text" },
  deepseek: { src: deepseek, paint: "own" },
  hermes: { src: hermes, paint: "text" },
  omp: { src: omp, paint: "own" },
  opencode: { src: opencode, paint: "text" },
  pi: { src: pi, paint: "own" },
};

/** The mark of the tool behind an engine, so people pick by the one they know. Decorative: the engine's name sits beside it. */
export function EngineLogo({ harness, size = 20 }: { harness: string; size?: number }) {
  const mark = MARKS[harness];
  if (mark?.paint === "own")
    return (
      // No zoom: a small decorative mark beside the engine's name.
      <img
        src={mark.src}
        alt=""
        width={size}
        height={size}
        data-engine={harness}
        className="shrink-0 object-contain"
        style={{ width: size, height: size }}
      />
    );
  if (mark) {
    const shape = `url("${mark.src}") center / contain no-repeat`;
    return (
      <span
        aria-hidden="true"
        data-engine={harness}
        className="inline-block shrink-0 bg-current"
        style={{ width: size, height: size, mask: shape, WebkitMask: shape }}
      />
    );
  }
  const className = "shrink-0 text-muted-foreground";
  if (harness === "decision")
    return <LightningIcon size={size} className={className} aria-hidden="true" />;
  if (harness === "fixture")
    return <FlaskIcon size={size} className={className} aria-hidden="true" />;
  // A remote AG-UI agent: an engine reached over the network.
  if (harness === "ag-ui")
    return <GlobeIcon size={size} className={className} aria-hidden="true" />;
  return <CpuIcon size={size} className={className} aria-hidden="true" />;
}
