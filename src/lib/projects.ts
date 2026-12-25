export const FRAME_RATES = [24, 25, 30, 50, 60] as const;

export class ValidationError extends Error {}

export function parseProject(input: unknown): { name: string; fps: number } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("Provide a project name and frame rate.");
  }
  const { name, fps = 30 } = input as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100) {
    throw new ValidationError("Project names must contain 1–100 characters.");
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new ValidationError("Project names cannot contain control characters.");
  }
  if (typeof fps !== "number" || !(FRAME_RATES as readonly number[]).includes(fps)) {
    throw new ValidationError("Choose 24, 25, 30, 50, or 60 FPS.");
  }
  return { name: name.trim(), fps };
}
