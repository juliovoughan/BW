import type { Tick } from '@blackwater/core';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export interface WorldCalendar {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dayOfYear: number;
  season: Season;
  seasonProgress: number;
  /** Relative daylight intensity, 0 at night and 1 around solar noon. */
  daylight: number;
  dayLength: number;
  /** Local solar hours; there is deliberately no daylight-saving clock jump. */
  sunrise: number;
  sunset: number;
}

export const WORLD_EPOCH_MS = Date.UTC(2026, 8, 1);
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const LATITUDE_RAD = 39.6 * Math.PI / 180;

/** Calendar-based seasons and continuous daylight at Blackwater Bay's latitude. */
export function calendarAt(tick: Tick): WorldCalendar {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new Error('Calendar requires a non-negative integer minute');
  const at = WORLD_EPOCH_MS + tick * MINUTE_MS;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) throw new Error('Calendar minute is outside the supported date range');
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  const yearStart = Date.UTC(year, 0, 1);
  const dayOfYear = Math.floor((at - yearStart) / DAY_MS) + 1;
  const fractionalDay = dayOfYear + (hour + minute / 60) / 24;
  // Solar declination yields a smooth seasonal transition including leap years.
  const declination = 0.4091 * Math.sin(2 * Math.PI * (fractionalDay - 81) / 365.2425);
  const halfDayAngle = Math.acos(Math.max(-1, Math.min(1, -Math.tan(LATITUDE_RAD) * Math.tan(declination))));
  const dayLength = 24 * halfDayAngle / Math.PI;
  const sunrise = 12 - dayLength / 2;
  const sunset = 12 + dayLength / 2;
  const localHour = hour + minute / 60;
  const daylight = localHour >= sunrise && localHour <= sunset
    ? Math.max(0, Math.sin(Math.PI * (localHour - sunrise) / dayLength))
    : 0;
  let season: Season;
  let seasonStart: number;
  let seasonEnd: number;
  if (month >= 3 && month <= 5) {
    season = 'spring'; seasonStart = Date.UTC(year, 2, 1); seasonEnd = Date.UTC(year, 5, 1);
  } else if (month >= 6 && month <= 8) {
    season = 'summer'; seasonStart = Date.UTC(year, 5, 1); seasonEnd = Date.UTC(year, 8, 1);
  } else if (month >= 9 && month <= 11) {
    season = 'autumn'; seasonStart = Date.UTC(year, 8, 1); seasonEnd = Date.UTC(year, 11, 1);
  } else {
    season = 'winter';
    seasonStart = Date.UTC(month === 12 ? year : year - 1, 11, 1);
    seasonEnd = Date.UTC(month === 12 ? year + 1 : year, 2, 1);
  }
  return { year, month, day, hour, minute, dayOfYear, season, seasonProgress: (at - seasonStart) / (seasonEnd - seasonStart), daylight, dayLength, sunrise, sunset };
}

/** °C target: Atlantic thermal lag moderates coastal swings, inland has larger swings. */
export function seasonalTemperature(tick: Tick, coastal: boolean): number {
  const calendar = calendarAt(tick);
  const day = calendar.dayOfYear + (calendar.hour + calendar.minute / 60) / 24;
  const seasonal = (coastal ? 10.5 : 13) * Math.cos(2 * Math.PI * (day - (coastal ? 214 : 201)) / 365.2425);
  const diurnal = (coastal ? 2.1 : 4.2) * Math.cos(2 * Math.PI * (calendar.hour + calendar.minute / 60 - 15) / 24);
  return 12 + seasonal + diurnal;
}
