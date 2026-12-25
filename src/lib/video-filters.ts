import { frameSeconds, type Shot, type VideoDocument } from "./video-model";

export function shotFilter(shot: Shot, document: VideoDocument, width: number, height: number, fadeOut: boolean) {
  const fps = document.fps, duration = shot.frames / fps;
  const filters = [`setpts=PTS-STARTPTS`, `fps=${fps}`, `scale=${width}:${height}:force_original_aspect_ratio=decrease`, `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`, "setsar=1"];
  const progress = `on/${Math.max(1, shot.frames - 1)}`;
  if (shot.motion !== "none") {
    const zoom = shot.motion === "zoom-in" ? `1+0.04*${progress}` : shot.motion === "zoom-out" ? `1.04-0.04*${progress}` : "1.04";
    const x = shot.motion === "pan-right" ? `(iw-iw/zoom)*${progress}` : shot.motion === "pan-left" ? `(iw-iw/zoom)*(1-${progress})` : "iw/2-iw/zoom/2";
    filters.push(`zoompan=z='${zoom}':x='${x}':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${fps}`);
  }
  if (document.grade === "cinematic") filters.push("eq=contrast=1.04:saturation=0.94:brightness=-0.005", "colorbalance=bs=0.02:rh=0.025");
  if (document.grade === "warm") filters.push("colorbalance=rs=0.025:rh=0.04:bh=-0.02", "eq=saturation=1.03");
  filters.push(`tpad=stop_mode=clone:stop_duration=${duration.toFixed(6)}`, `trim=end_frame=${shot.frames}`, `setpts=N/(${fps}*TB)`);
  // Fade through black stays inside the existing shot duration. It cannot
  // shorten narration like overlapping crossfades would without extra handles.
  const fade = Math.min(document.transitionMs / 1000 / 2, duration / 3);
  if (shot.transition === "fadeblack") filters.push(`fade=t=in:st=0:d=${fade.toFixed(6)}`);
  if (fadeOut) filters.push(`fade=t=out:st=${Math.max(0, duration - fade).toFixed(6)}:d=${fade.toFixed(6)}`);
  filters.push("format=yuv420p");
  return filters.join(",");
}

export function mixFilter(document: VideoDocument) {
  const duration = Number(frameSeconds(Math.ceil(document.narration.outputDurationUs * document.fps / 1_000_000), document.fps));
  const voice = `[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${duration.toFixed(6)},asetpts=PTS-STARTPTS`;
  if (!document.music.assetId) return `${voice}[audio]`;
  const music = document.music, fadeIn = Math.min(music.fadeInMs / 1000, duration / 2), fadeOut = Math.min(music.fadeOutMs / 1000, duration / 2);
  const filters = [
    `${voice}${music.ducking ? ",asplit=2[narration][sidechain]" : "[narration]"}`,
    `[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${duration.toFixed(6)},asetpts=PTS-STARTPTS,volume=${Math.pow(10, music.volumeDb / 20).toFixed(8)},afade=t=in:st=0:d=${fadeIn.toFixed(6)},afade=t=out:st=${(duration - fadeOut).toFixed(6)}:d=${fadeOut.toFixed(6)}[music]`,
  ];
  if (music.ducking) filters.push("[music][sidechain]sidechaincompress=threshold=0.015625:ratio=8:attack=25:release=500:makeup=1:link=maximum:detection=rms[ducked]");
  filters.push(`[narration][${music.ducking ? "ducked" : "music"}]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0:latency=1[audio]`);
  return filters.join(";");
}
