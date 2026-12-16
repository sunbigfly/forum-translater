const months = 'January February March April May June July August September October November December'.split(' ');
const localClock = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function localTime(date: Date): string {
  const label = localClock.resolvedOptions().timeZone === 'Asia/Shanghai' ? '本地（北京）' : '本地';
  return label + ' ' + localClock.format(date);
}

export function timestampDate(link: Element): Date | undefined {
  const time = link.matches('time') ? link : link.querySelector('time');
  const instant = Date.parse(time?.getAttribute('datetime') ?? '');
  if (Number.isFinite(instant)) return new Date(instant);
  // X Web only shows a relative label in the feed. The upper bits of a
  // Snowflake status ID encode the creation time in milliseconds.
  const id = /\/status\/(\d{15,19})(?:[/?#]|$)/.exec(link.closest('a')?.getAttribute('href') ?? '')?.[1];
  if (id) return new Date(Number(BigInt(id) >> 22n) + 1288834974657);
}

// X displays the browser's local wall time, including in its native hover popup.
export function postDate(text: string, popup: boolean): string | undefined {
  const match = /^(?:(\d{1,2}):([0-5]\d)\s*(AM|PM)\s*·\s*)?([A-Za-z]+) (\d{1,2})(?:, (\d{4}))?$/.exec(text);
  if (!match?.[4]) return;
  const [, hour, minute, period, name, day, year] = match;
  const month = months.findIndex(value => name === value || name === value.slice(0, 3));
  if (month < 0 || (hour && (!year || +hour < 1 || +hour > 12))) return;
  const date = new Date(Number(year ?? 2000), month, Number(day), Number(hour ?? 0) % 12 + (period === 'PM' ? 12 : 0), Number(minute ?? 0));
  if (date.getMonth() !== month) return;
  if (popup && hour) return localTime(date);
  const calendar = (year ? year + '年' : '') + String(month + 1) + '月' + String(Number(day)) + '日';
  return hour ? calendar + (period === 'AM' ? ' 上午' : ' 下午') + String(+hour) + ':' + minute : calendar;
}
