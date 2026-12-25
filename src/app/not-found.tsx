import Link from "next/link";

export default function NotFound() {
  return <div className="coming-soon panel"><span className="eyebrow">404 · OUT OF FRAME</span><h1>This page isn’t in your timeline.</h1><p>The project or page could not be found.</p><Link href="/" className="button primary">Back to dashboard</Link></div>;
}
