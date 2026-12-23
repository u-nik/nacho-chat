// Messages carry the time they were really sent. So that the pictures show a morning at work whenever they are taken,
// the browser lives where it is ten o'clock now.
const ZONES = [
  "Pacific/Auckland",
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
  "Africa/Lagos",
  "UTC",
  "Atlantic/Azores",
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
  return ZONES.find((zone) => hourIn(zone) === 10) ?? "UTC";
}
