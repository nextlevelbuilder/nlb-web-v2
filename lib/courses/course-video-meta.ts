/**
 * Facts carried by a course video's description, whose last line reads
 * "Diễn giả: <name> · YYYY-MM-DD" (or "Speaker: …") by house convention.
 */

/** Speaker from the description's last line, or null. */
export function speakerOf(description: string): string | null {
  const match = /(?:Diễn giả|Speakers?)\s*:\s*([^·\n]+?)\s*(?:·|$)/imu.exec(description);
  return match ? match[1].trim() : null;
}

/** Recording date (YYYY-MM-DD) from the speaker line, or null when the line has no valid date. */
export function recordedOnOf(description: string): string | null {
  const match = /(?:Diễn giả|Speakers?)\s*:[^\n]*·\s*(\d{4}-\d{2}-\d{2})\s*$/imu.exec(description);
  if (!match) return null;
  return Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`)) ? null : match[1];
}
