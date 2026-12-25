"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <div className="coming-soon panel"><span className="eyebrow">WORKSPACE UNAVAILABLE</span><h1>We couldn’t load your workspace.</h1><p>Check the local server output. If this is a fresh installation, run <code>npm run setup</code> to create the database.</p><button className="button primary" onClick={reset}>Try again</button></div>;
}
