// Messages carry the time they were really sent. So that the pictures show a morning at work whenever they are taken,
// the browser lives where it is ten o'clock now. One zone for every hour, all but Auckland, Cairo and the Azores
// without daylight saving time; the zones after these three stand in for them in the other half of the year.
const ZONES = [
  "Pacific/Auckland",
  "Pacific/Fiji",
  "Asia/Magadan",
  "Australia/Brisbane",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Asia/Bangkok",
  "Asia/Dhaka",
  "Asia/Karachi",
  "Asia/Dubai",
  "Africa/Nairobi",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Africa/Lagos",
  "UTC",
  "Atlantic/Azores",
  "Atlantic/Cape_Verde",
  "Atlantic/South_Georgia",
  "America/Sao_Paulo",
  "America/Puerto_Rico",
  "America/Lima",
  "America/Costa_Rica",
  "America/Phoenix",
  "Pacific/Pitcairn",
  "Pacific/Gambier",
  "Pacific/Honolulu",
  "Pacific/Pago_Pago",
];

function hourIn(timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(new Date()));
}

export function workingHoursZone(): string {
  const zone = ZONES.find((candidate) => hourIn(candidate) === 10);
  if (zone === undefined) {
    throw new Error("In none of the zones it is ten o'clock now.");
  }
  return zone;
}
