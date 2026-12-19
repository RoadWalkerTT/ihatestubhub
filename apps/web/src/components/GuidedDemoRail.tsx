"use client";

import type { UiStrings } from "@/lib/i18n";

export interface DemoMissionsState {
  scalperBlocked: boolean;
  faceValueReissued: boolean;
  lotteryAudited: boolean;
  fairPassVerified: boolean;
}

interface GuidedDemoRailProps {
  t: UiStrings;
  missions: DemoMissionsState;
  onJumpToMission: (mission: 1 | 2 | 3 | 4) => void;
}

export function GuidedDemoRail({ t, missions, onJumpToMission }: GuidedDemoRailProps) {
  const items: Array<{
    id: 1 | 2 | 3 | 4;
    title: string;
    desc: string;
    done: boolean;
  }> = [
    { id: 1, title: t.mission1Title, desc: t.mission1Desc, done: missions.scalperBlocked },
    { id: 2, title: t.mission2Title, desc: t.mission2Desc, done: missions.faceValueReissued },
    { id: 3, title: t.mission3Title, desc: t.mission3Desc, done: missions.lotteryAudited },
    { id: 4, title: t.mission4Title, desc: t.mission4Desc, done: missions.fairPassVerified }
  ];

  const completedCount = items.filter((i) => i.done).length;

  return (
    <section className="mission-box" aria-label={t.missionHeading}>
      <div className="mission-header">
        <div className="row-gap">
          <span className="badge ink">{t.missionHeading}</span>
          <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{t.missionSubheading}</span>
        </div>
        <span className={`badge ${completedCount === 4 ? "emerald" : "marigold"}`}>
          {completedCount} / 4 {t.missionDoneBadge}
        </span>
      </div>

      <div className="mission-grid">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`mission-card ${item.done ? "done" : ""}`}
            onClick={() => onJumpToMission(item.id)}
          >
            <div className="mission-title">
              <span>{item.title}</span>
              {item.done && <span className="badge emerald">{t.missionDoneBadge}</span>}
            </div>
            <div className="mission-desc">{item.desc}</div>
          </button>
        ))}
      </div>
    </section>
  );
}
