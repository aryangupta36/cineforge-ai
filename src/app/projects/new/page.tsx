import { PageHeading } from "@/components/page-heading";
import { NewProjectForm } from "@/components/new-project-form";
import { AudioLines, HardDrive, MonitorPlay } from "lucide-react";

export const metadata = { title: "New Project" };

export default function NewProject() {
  return <><PageHeading eyebrow="A FRESH TIMELINE" title="Start something worth watching." description="Set the stage for your next YouTube video." /><div className="new-project-layout"><NewProjectForm /><aside className="project-tips"><span className="eyebrow">MADE FOR YOUR WORKFLOW</span><div><AudioLines /><h3>Your voice leads the way.</h3><p>Your recorded narration sets the pace for footage, captions and music.</p></div><div><MonitorPlay /><h3>A YouTube-ready canvas.</h3><p>Every project starts in 1920 × 1080, with a 16:9 aspect ratio.</p></div><div><HardDrive /><h3>Right here on your machine.</h3><p>Project metadata is saved locally. No cloud account or API key is required.</p></div></aside></div></>;
}
