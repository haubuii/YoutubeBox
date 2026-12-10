export const glassTheme = {
  bg: {
    canvas: '#06080F',
    deep: '#0A0E1A',
    gradientPrimary: ['#0B1324', '#06080F', '#071318'] as const,
    modalOverlay: 'rgba(4, 6, 12, 0.88)',
  },
  glass: {
    surface: 'rgba(255, 255, 255, 0.045)',
    surfaceHover: 'rgba(255, 255, 255, 0.075)',
    surfaceElevated: 'rgba(16, 22, 36, 0.78)',
    border: 'rgba(255, 255, 255, 0.10)',
    borderStrong: 'rgba(255, 255, 255, 0.18)',
  },
  accent: {
    emerald: '#10E89A',
    emeraldSoft: 'rgba(16, 232, 154, 0.14)',
    emeraldBorder: 'rgba(16, 232, 154, 0.35)',
    cyan: '#38BDF8',
    cyanSoft: 'rgba(56, 189, 248, 0.14)',
    cyanBorder: 'rgba(56, 189, 248, 0.35)',
    rose: '#FB7185',
    roseSoft: 'rgba(251, 113, 133, 0.16)',
    amber: '#FBBF24',
  },
  text: {
    primary: '#F8FAFC',
    secondary: '#94A3B8',
    muted: '#64748B',
    inverse: '#04120C',
  },
  radius: {
    sm: 10,
    md: 16,
    lg: 22,
    pill: 999,
  },
};

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const padSec = seconds < 10 ? `0${seconds}` : `${seconds}`;
  if (hours > 0) {
    const padMin = minutes < 10 ? `0${minutes}` : `${minutes}`;
    return `${hours}:${padMin}:${padSec}`;
  }
  return `${minutes}:${padSec}`;
}

export function formatMillis(ms: number): string {
  return formatDuration(Math.floor(Math.max(0, ms) / 1000));
}

export function formatRoomCode(code: string): string {
  const clean = code.replace(/\D/g, '');
  if (clean.length !== 6) return code;
  return `${clean.slice(0, 3)} • ${clean.slice(3)}`;
}
