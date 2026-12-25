import { CheckCircle2, CircleDashed, HardDrive, RefreshCw } from "lucide-react";
import { PageHeading } from "@/components/page-heading";
import { systemStatus } from "@/lib/system";
import { db } from "@/lib/db";
import { mediaRoot, uploadLimit } from "@/lib/media-storage";
import { formatBytes } from "@/lib/media-types";
import { workerStatus } from "@/lib/whisper-config";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

export default async function Settings() {
  const system = await systemStatus();
  const worker = await workerStatus();
  let database = false;
  try { await db.$queryRaw`SELECT 1`; database = true; } catch { /* Show actual status. */ }
  return <><PageHeading eyebrow="YOUR LOCAL SETUP" title="Studio settings" description="A clear view of what’s running on your machine." action={<a href="/settings" className="button secondary"><RefreshCw size={15} />Refresh checks</a>} /><section className="panel settings-panel"><h2>System readiness</h2><p>Live checks of the database and media executables.</p>{[
    { name: "Node.js", available: true, detail: system.node },
    { name: "SQLite + Prisma", available: database, detail: database ? "Connected to the project database" : "Database unavailable. Run npm run setup." },
    { name: "FFmpeg", available: system.ffmpeg.available, detail: system.ffmpeg.version },
    { name: "FFprobe", available: system.ffprobe.available, detail: system.ffprobe.version },
    { name: "Whisper model", available: worker.modelReady, detail: worker.modelReady ? `${worker.model} model available locally · CPU int8` : "Prepare with npm run whisper:setup." },
    { name: "Background worker", available: worker.online, detail: worker.online ? "Connected · one processing job at a time" : "Offline. Start with npm run worker; queued jobs are preserved." },
  ].map(item => <div className="system-row" key={item.name}><div className={item.available ? "system-ok" : "system-missing"}>{item.available ? <CheckCircle2 size={19} /> : <CircleDashed size={19} />}</div><div><strong>{item.name}</strong><p>{item.detail}</p></div><span className={`system-badge ${item.available ? "ready" : ""}`}>{item.available ? "Ready" : "Check setup"}</span></div>)}</section><section className="panel settings-panel"><h2><HardDrive size={19} />Local storage</h2><p>Project metadata defaults to <code>storage/cineforge.db</code>. Set <code>DATABASE_URL</code> in your local <code>.env</code> to use a different SQLite file.</p><p>Imported media: <code>{mediaRoot()}</code></p><p>Upload limit: <strong>{formatBytes(uploadLimit())}</strong> per file. Set <code>MEDIA_ROOT</code> or <code>MAX_UPLOAD_BYTES</code> to change these defaults. Existing files stay in their original storage root, so move that folder’s contents when changing MEDIA_ROOT.</p><p>FFmpeg paths can be overridden with <code>FFMPEG_PATH</code> and <code>FFPROBE_PATH</code>. Restart the server after changing environment settings.</p><p className="field-help">Caption styles are saved in Caption Studio. Frame rate, transitions, motion, colour and music settings are saved per project in Video Editor.</p></section></>;
}
