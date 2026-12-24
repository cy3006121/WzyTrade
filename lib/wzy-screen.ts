/** Local daily-bar screen. No model inference, network requests, or persistence. */
export type ScreenRow = {
  ticker: string; close: number; momentum: number; amount: number; atrPct: number; reason: string;
};
type Bar = { high:number; low:number; close:number; volume:number };
const columns = ['date', 'ticker', 'open', 'high', 'low', 'close', 'volume'];
const maxBytes = 12 * 1024 * 1024, maxLines = 150_000;

function cells(line: string, n: number) {
  if (line.length > 512) throw Error(`第 ${n} 行過長，請確認 CSV 格式。`);
  const fields = line.split(',').map(v => v.trim().replace(/^"([^"]*)"$/, '$1').trim());
  if (fields.length !== columns.length || fields.some(v => v.includes('"')))
    throw Error(`第 ${n} 行格式錯誤，請使用七欄 CSV，數字不加千分位。`);
  return fields;
}

function numberField(v: string, n: number) {
  const x = Number(v);
  if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(v) || !(x > 0 && Number.isFinite(x)))
    throw Error(`第 ${n} 行的價格和成交量須為正數。`);
  return x;
}

function evaluate(ticker: string, bars: Bar[]): ScreenRow {
  const {close} = bars[99];
  const momentum = (close / bars[79].close - 1) * 100;
  const amount = bars.slice(-20).reduce((s, b) => s + b.close * b.volume, 0) / 20;
  // Match features.mjs exactly: 100 bars yield 99 true ranges with a prior close.
  const tr = bars.slice(1).map((b,i) => Math.max(b.high, bars[i].close) - Math.min(b.low, bars[i].close));
  let atr = tr.slice(0,14).reduce((a,b) => a+b, 0) / 14;
  for (let i = 14; i < tr.length; i++) atr = (13 * atr + tr[i]) / 14;
  const width = atr / close, atrPct = 100 * width;
  if (![momentum, amount, atrPct].every(Number.isFinite) || amount <= 0)
    throw Error(`${ticker} 的數值超出計算範圍。`);
  const reason = close < 5 ? '股價低於 5 美元'
    : amount < 25_000_000 ? '日均成交額不足 2,500 萬美元'
    : width < 0.005 ? '波動低於 0.5%' : width > 0.10 ? '波動高於 10%' : '';
  return {ticker, close, momentum, amount, atrPct, reason};
}

export function runScreen(text: string, tickers: readonly string[], calendar: readonly string[]) {
  if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes)
    throw Error('CSV 超過 12 MB，請縮短日期範圍。');
  const lines = text.trim().split(/\r\n?|\n/, maxLines + 2);
  if (lines.length > maxLines + 1) throw Error('CSV 資料超過 150,000 行，請縮短日期範圍。');
  const header = cells(lines[0], 1).map(s => s.toLowerCase());
  const order = columns.map(c => header.indexOf(c));
  if (order.includes(-1)) throw Error(`CSV 首行須包含 ${columns.join(',')}，每欄一次。`);
  const pool = new Set(tickers), trading = new Set(calendar);
  const series = new Map<string, Map<string, Bar>>();
  const ignored = new Set<string>(), seen = new Set<string>();
  let day = '';
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const fields = cells(lines[i], i+1);
    const [date, code, ...values] = order.map(j => fields[j]);
    const ticker = code.toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(ticker)) throw Error(`第 ${i+1} 行股票代號有誤。`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date)
      throw Error(`第 ${i+1} 行日期有誤，請使用 YYYY-MM-DD。`);
    const key = ticker + ':' + date;
    if (seen.has(key)) throw Error(`第 ${i+1} 行重複提供 ${ticker} 在 ${date} 的資料。`);
    seen.add(key);
    const [open, high, low, close, volume] = values.map(v => numberField(v, i+1));
    if (low > Math.min(open, close) || high < Math.max(open, close))
      throw Error(`第 ${i+1} 行的開盤價或收盤價超出當日高低範圍。`);
    if (!pool.has(ticker)) { ignored.add(ticker); continue; }
    if (!trading.has(date)) throw Error(`第 ${i+1} 行的 ${date} 不在可用交易日曆內。`);
    if (date > day) day = date;
    if (!series.has(ticker)) series.set(ticker, new Map());
    series.get(ticker)!.set(date, {high, low, close, volume});
  }
  if (!seen.size) throw Error('CSV 內沒有日線資料。');
  const end = calendar.indexOf(day) + 1;
  const dates = calendar.slice(Math.max(0, end - 100), end);
  const rows: ScreenRow[] = [];
  for (const [ticker, history] of series) {
    if (dates.length === 100 && dates.every(d => history.has(d)))
      rows.push(evaluate(ticker, dates.map(d => history.get(d)!)));
  }
  rows.sort((a,b) => Number(!!a.reason) - Number(!!b.reason) || b.momentum - a.momentum || a.ticker.localeCompare(b.ticker));
  return {day, rows, incomplete: series.size - rows.length, ignored: ignored.size};
}
