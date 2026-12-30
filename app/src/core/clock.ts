/** Time of day, with the date once `span` is longer than a day. */
export function clock(at: number, span = 0): string {
  const date = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  const time = `${two(date.getHours())}:${two(date.getMinutes())}`
  return span > 86_400_000 ? `${date.getDate()}/${date.getMonth() + 1} ${time}` : time
}
