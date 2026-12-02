// Yumon Studio: twelve small fine-tunes on one desk. One command bar with three equal ways in
// (route a request, open a station, build a launch kit); every run becomes a sheet.
import { useCallback, useEffect, useRef, useState } from "react";
import { type StudioInfo, studioInfo } from "./client.ts";
import { guessKit, KIT_STATIONS, kitBriefs } from "./kit.ts";
import type { Brief } from "./repair.ts";
import { briefFromTopic, KitSheet, runSheet, type KitSheetData, type SheetData, StationSheet, type StationSheetData } from "./Sheets.tsx";
import { STATION, STATIONS, type StationId } from "./stations.ts";
import "./studio.css";

const STORE = "yumon-studio-v1";
let nextKey = Date.now();
const key = () => `s${(nextKey++).toString(36)}`;

function load(): SheetData[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "[]") as SheetData[];
    // A run that was streaming when the page closed did not finish.
    return raw.map((s) => (s.kind === "station" && s.run.status === "running" ? { ...s, run: { status: "idle", live: "" } } : s));
  } catch {
    return [];
  }
}

export function StudioApp() {
  const [sheets, setSheets] = useState<SheetData[]>(load);
  const [command, setCommand] = useState("");
  const [info, setInfo] = useState<StudioInfo | null>(null);
  const [infoErr, setInfoErr] = useState<string | null>(null);
  const [building, setBuilding] = useState<string | null>(null);
  const sheetsRef = useRef(sheets);

  useEffect(() => {
    sheetsRef.current = sheets;
    try {
      localStorage.setItem(STORE, JSON.stringify(sheets));
    } catch {
      /* private mode or full: the desk just will not survive a reload */
    }
  }, [sheets]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const i = await studioInfo();
        if (alive) {
          setInfo(i);
          setInfoErr(null);
        }
      } catch (e: any) {
        if (alive) setInfoErr(e?.message ?? String(e));
      }
    };
    poll();
    const t = setInterval(poll, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const update = useCallback((k: string, patch: Partial<StationSheetData> | ((s: StationSheetData) => Partial<StationSheetData>)) => {
    setSheets((all) => all.map((s) => (s.key === k && s.kind === "station" ? { ...s, ...(typeof patch === "function" ? patch(s) : patch) } : s)));
  }, []);
  const remove = useCallback((k: string) => {
    setSheets((all) => {
      const kit = all.find((s) => s.key === k && s.kind === "kit") as KitSheetData | undefined;
      const drop = new Set([k, ...(kit?.children ?? [])]);
      return all.filter((s) => !drop.has(s.key));
    });
  }, []);
  // Runs still streaming just patch keys that are gone; a kit build stops at its next sheet.
  const clearDesk = () => {
    if (window.confirm(`Clear all ${sheets.length} sheets from the desk? This cannot be undone.`)) setSheets([]);
  };

  /** A new station sheet at the top; runs at once when `run` is set. */
  const openStation = useCallback(
    (station: StationId, brief: Brief, run = false) => {
      const sheet: StationSheetData = { kind: "station", key: key(), station, brief, run: { status: "idle", live: "" }, edited: null };
      setSheets((all) => [sheet, ...all]);
      if (run) void runSheet(sheet, update);
      requestAnimationFrame(() => document.getElementById(sheet.key)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    },
    [update],
  );

  const text = command.trim();
  const route = () => text && openStation("router", { text }, true);
  const station = (id: StationId) => openStation(id, text ? briefFromTopic(id, text) : { ...STATION[id].example });
  const newKit = () => {
    const pitch = text || "An app that connects busy dog owners with trusted local walkers";
    const kit: KitSheetData = { kind: "kit", key: key(), brief: guessKit(pitch), include: KIT_STATIONS.filter((s) => s.on).map((s) => s.id), children: [] };
    setSheets((all) => [kit, ...all]);
    requestAnimationFrame(() => document.getElementById(kit.key)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const buildKit = async (k: string) => {
    const kit = sheetsRef.current.find((s) => s.key === k) as KitSheetData | undefined;
    if (!kit) return;
    const briefs = kitBriefs(kit.brief);
    const children: StationSheetData[] = kit.include.map((id) => ({ kind: "station", key: key(), station: id, brief: briefs[id], run: { status: "idle", live: "" }, edited: null, kit: k }));
    setSheets((all) => {
      const old = new Set(kit.children);
      return [...all.filter((s) => !old.has(s.key)).map((s) => (s.key === k ? { ...kit, children: children.map((c) => c.key) } : s)), ...children];
    });
    setBuilding(k);
    for (const c of children) {
      if (!sheetsRef.current.some((s) => s.key === k)) break; // kit removed mid-build
      await runSheet(c, update);
    }
    setBuilding(null);
  };

  const loaded = info?.specialists.filter((s) => s.status === "ready").length ?? 0;
  const top = sheets.filter((s) => s.kind === "kit" || !s.kit);

  return (
    <div className="studio">
      <header className="bar">
        <a className="mark" href="/studio">
          Yumon <em>Studio</em>
        </a>
        <nav>
          <a href="/">Search</a>
          <a href="/monitor">Monitor</a>
        </nav>
        <span className="bar-status" data-ok={!infoErr}>
          {infoErr ? `server: ${infoErr}` : info ? `${loaded}/12 warm · ${info.waiting} queued` : "connecting"}
        </span>
      </header>

      {/* <section className="hero">
        <h1>
          <span className="h-line">Twelve small minds,</span>
          <span className="h-line h-serif">one desk.</span>
        </h1>
        <p className="hero-sub">
          Each station is its own 10M-parameter Yumon fine-tune, int8, on this server's GPU. It drafts; plain rules check the draft and say what they changed; you edit, reroll a scenario, or move on.
        </p>
        <div className="ticker" aria-hidden>
          <div>
            {[...STATIONS, ...STATIONS].map((s, i) => (
              <span key={i} style={{ color: s.accent }}>
                {s.name}
              </span>
            ))}
          </div>
        </div>
      </section> */}

      <section className="command">
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && route()}
          placeholder="Say what you want made, or paste a pitch"
          aria-label="Command"
        />
        <div className="command-ways">
          <button onClick={route} disabled={!text}>
            <b>Route it</b>
            <small>the router picks a station</small>
          </button>
          <button onClick={newKit}>
            <b>Launch kit</b>
            <small>one pitch, every station</small>
          </button>
          <span className="or">or pick a station</span>
        </div>
        <div className="stations">
          {STATIONS.map((s, i) => {
            const st = info?.specialists.find((x) => x.id === s.id);
            return (
              <button key={s.id} className="station" style={{ "--accent": s.accent } as React.CSSProperties} onClick={() => station(s.id)} data-station={s.id}>
                <span className="station-num">{String(i + 1).padStart(2, "0")}</span>
                <span className="station-name">{s.name}</span>
                <span className="station-does">{s.does}</span>
                <span className="station-out">{s.output}</span>
                <span className="station-dot" data-status={st?.status ?? "off"} title={st ? `${st.model}: ${st.status}${st.error ? ` (${st.error})` : ""}` : ""} />
              </button>
            );
          })}
        </div>
      </section>

      <main className="desk">
        {!top.length && <p className="desk-empty">The desk is empty. Everything you make lands here, newest first.</p>}
        {top.length > 0 && (
          <div className="desk-tools">
            <span className="muted">
              {top.length} {top.length === 1 ? "sheet" : "sheets"} on the desk
            </span>
            <button onClick={clearDesk}>Clear desk</button>
          </div>
        )}
        {top.map((s) =>
          s.kind === "kit" ? (
            <div id={s.key} key={s.key}>
              <KitSheet kit={s} setKit={(patch) => setSheets((all) => all.map((x) => (x.key === s.key ? ({ ...x, ...patch } as KitSheetData) : x)))} build={() => buildKit(s.key)} remove={() => remove(s.key)} building={building === s.key}>
                {s.children.map((c) => {
                  const child = sheets.find((x) => x.key === c);
                  return child && child.kind === "station" ? (
                    <div id={child.key} key={child.key}>
                      <StationSheet sheet={child} update={update} remove={remove} openStation={openStation} />
                    </div>
                  ) : null;
                })}
              </KitSheet>
            </div>
          ) : (
            <div id={s.key} key={s.key}>
              <StationSheet sheet={s} update={update} remove={remove} openStation={openStation} />
            </div>
          ),
        )}
      </main>
      <footer className="foot">
        Models: yumon-studio-* and yumon-gherkin-game-maxfly, exported from yumon-pet, quantized by Hyperfield. Renderers read only the lines that match each station's training grammar.
      </footer>
    </div>
  );
}
